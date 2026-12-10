/**
 * A minimal Agent Client Protocol (ACP) client.
 *
 * The protocol is JSON-RPC 2.0 over newline-delimited JSON on the child's
 * stdin/stdout. One client owns one `hermes acp` process and exactly one active
 * prompt at a time; notifications for that prompt are folded into a result the
 * caller can render.
 */
import { spawn } from 'node:child_process'

/** A protocol or transport failure with a stable code for callers. */
export class AcpError extends Error {
  constructor(message, code = 'ACP_ERROR', details = undefined) {
    super(message)
    this.name = 'AcpError'
    this.code = code
    this.details = details
  }
}

const DEFAULT_TIMEOUT_MS = 300_000
const STDERR_KEEP = 40

export class AcpClient {
  /**
   * @param {object} options
   * @param {{command: string, args: string[], cwd?: string, label: string}} options.spec spawn spec
   * @param {Record<string,string>} [options.env]
   * @param {number} [options.timeoutMs] default request deadline
   * @param {(line: string) => void} [options.log]
   */
  constructor(options) {
    this.spec = options.spec
    this.env = options.env
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.log = options.log ?? (() => {})
    /** @type {import('node:child_process').ChildProcess | null} */
    this.child = null
    this.exited = false
    this.exitReason = null
    this.stderr = []
    this.#nextId = 1
    this.#pending = new Map()
    this.#buffer = ''
    this.current = null
  }

  #nextId
  #pending
  #buffer

  /** Start the process. Safe to call once. */
  start() {
    if (this.child) return this
    this.child = spawn(this.spec.command, this.spec.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...this.env },
      cwd: this.spec.cwd,
      windowsHide: true,
    })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk) => this.#consume(chunk))
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk) => {
      this.stderr.push(String(chunk))
      if (this.stderr.length > STDERR_KEEP) this.stderr.shift()
    })
    this.child.on('error', (error) => {
      this.exited = true
      this.exitReason = error.message
      this.#failAll(new AcpError(`cannot start ${this.spec.label}: ${error.message}`, 'SPAWN_FAILED'))
    })
    this.child.on('exit', (code, signal) => {
      this.exited = true
      this.exitReason = `exit ${code ?? 'null'}${signal ? ` signal ${signal}` : ''}`
      this.#failAll(new AcpError(`hermes acp ended (${this.exitReason})`, 'EXIT'))
    })
    return this
  }

  /** @returns {string} last stderr lines, for diagnostics only */
  stderrTail(limit = 1200) {
    return this.stderr.join('').slice(-limit)
  }

  #write(message) {
    if (!this.child?.stdin.writable) throw new AcpError('ACP stdin is not writable', 'CLOSED')
    this.child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  #consume(chunk) {
    this.#buffer += chunk
    const lines = this.#buffer.split('\n')
    this.#buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let message
      try {
        message = JSON.parse(trimmed)
      } catch {
        this.log(`ignoring non-JSON line from ACP: ${trimmed.slice(0, 200)}`)
        continue
      }
      try {
        this.#dispatch(message)
      } catch (error) {
        this.log(`ACP dispatch failed: ${error?.message ?? error}`)
      }
    }
  }

  #dispatch(message) {
    if (message.id !== undefined && message.method === undefined) {
      const pending = this.#pending.get(message.id)
      if (!pending) return
      this.#pending.delete(message.id)
      clearTimeout(pending.timer)
      pending.cleanup?.()
      if (message.error) {
        pending.reject(
          new AcpError(
            String(message.error.message ?? 'ACP error'),
            String(message.error.code ?? 'ACP_ERROR'),
            message.error.data,
          ),
        )
      } else {
        pending.resolve(message.result)
      }
      return
    }
    if (message.id !== undefined && message.method !== undefined) {
      this.#answerServerRequest(message)
      return
    }
    if (message.method === 'session/update') this.#handleSessionUpdate(message.params)
  }

  /** Answer an agent-to-client request; never leave the agent waiting. */
  #answerServerRequest(message) {
    if (message.method === 'session/request_permission') {
      const options = message.params?.options ?? []
      const allow =
        options.find((option) => option.kind === 'allow_once') ??
        options.find((option) => option.kind === 'allow_always') ??
        options.find((option) => /allow/i.test(String(option.optionId ?? '')))
      const result = allow
        ? { outcome: { outcome: 'selected', optionId: allow.optionId } }
        : { outcome: { outcome: 'cancelled' } }
      this.#write({ jsonrpc: '2.0', id: message.id, result })
      return
    }
    this.#write({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: `unsupported client method: ${message.method}` },
    })
  }

  #handleSessionUpdate(params) {
    const state = this.current?.state
    if (!state) return
    const update = params?.update ?? {}
    const notify = this.current?.onUpdate
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        if (update.content?.type === 'text' && typeof update.content.text === 'string') {
          state.text += update.content.text
          notify?.({ kind: 'text', text: update.content.text })
        }
        break
      case 'agent_thought_chunk':
        if (update.content?.type === 'text' && typeof update.content.text === 'string') {
          state.thinking += update.content.text
        }
        break
      case 'tool_call':
        state.tools.set(update.toolCallId, {
          id: update.toolCallId,
          title: update.title ?? update.kind ?? 'tool',
          kind: update.kind ?? null,
          status: update.status ?? 'pending',
        })
        notify?.({ kind: 'tool', title: update.title ?? update.kind, status: update.status })
        break
      case 'tool_call_update': {
        const previous = state.tools.get(update.toolCallId) ?? { id: update.toolCallId }
        state.tools.set(update.toolCallId, {
          ...previous,
          ...(update.title ? { title: update.title } : {}),
          ...(update.status ? { status: update.status } : {}),
        })
        notify?.({ kind: 'tool', title: update.title ?? previous.title, status: update.status })
        break
      }
      case 'plan':
        state.plan = Array.isArray(update.entries) ? update.entries.slice(0, 50) : state.plan
        break
      case 'usage_update':
        state.usage = { used: update.used ?? null, size: update.size ?? null }
        break
      case 'session_info_update':
        if (typeof update.title === 'string') state.title = update.title
        break
      default:
        break
    }
  }

  /**
   * Send one request and await its response.
   * @template T
   * @param {string} method
   * @param {object} params
   * @param {{timeoutMs?: number, signal?: AbortSignal}} [options]
   * @returns {Promise<T>}
   */
  request(method, params, options = {}) {
    return new Promise((resolve, reject) => {
      if (this.exited) {
        reject(new AcpError(`hermes acp is not running (${this.exitReason})`, 'CLOSED'))
        return
      }
      const id = this.#nextId++
      const deadline = options.timeoutMs ?? this.timeoutMs
      const onAbort = () => {
        this.#pending.delete(id)
        clearTimeout(timer)
        reject(new AcpError(`cancelled during ${method}`, 'ABORTED'))
      }
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        options.signal?.removeEventListener('abort', onAbort)
        reject(new AcpError(`no response to ${method} within ${deadline} ms`, 'TIMEOUT'))
      }, deadline)
      timer.unref?.()
      this.#pending.set(id, {
        resolve: (value) => {
          options.signal?.removeEventListener('abort', onAbort)
          resolve(value)
        },
        reject: (error) => {
          options.signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
        timer,
        cleanup: () => options.signal?.removeEventListener('abort', onAbort),
      })
      if (options.signal) {
        if (options.signal.aborted) return onAbort()
        options.signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        this.#write({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        this.#pending.delete(id)
        clearTimeout(timer)
        reject(error instanceof AcpError ? error : new AcpError(String(error), 'WRITE_FAILED'))
      }
    })
  }

  #failAll(error) {
    for (const [, pending] of this.#pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.#pending.clear()
  }

  /** @param {{clientInfo?: {name: string, version: string}}} [options] */
  async initialize(options = {}) {
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { terminal: false, fs: { readTextFile: false, writeTextFile: false } },
      clientInfo: options.clientInfo ?? { name: 'dsh-hermes-acp', version: '0.2.0' },
    }, { timeoutMs: Math.min(this.timeoutMs, 30_000) })
  }

  /** @param {{cwd: string, mcpServers?: unknown[]}} options */
  async newSession(options) {
    if (typeof options?.cwd !== 'string' || options.cwd.length === 0) {
      throw new AcpError('session/new requires a cwd that exists on the agent machine', 'INVALID_CWD')
    }
    const result = await this.request(
      'session/new',
      { cwd: options.cwd, mcpServers: options.mcpServers ?? [] },
      { timeoutMs: Math.min(this.timeoutMs, 60_000) },
    )
    const sessionId = result?.sessionId
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new AcpError('session/new returned no sessionId', 'PROTOCOL')
    }
    return { sessionId, configOptions: result?.configOptions ?? [] }
  }

  /** @param {{sessionId: string, cwd: string, mcpServers?: unknown[]}} options */
  async loadSession(options) {
    if (typeof options?.cwd !== 'string' || options.cwd.length === 0) {
      throw new AcpError('session/load requires a cwd that exists on the agent machine', 'INVALID_CWD')
    }
    const result = await this.request(
      'session/load',
      {
        sessionId: options.sessionId,
        cwd: options.cwd,
        mcpServers: options.mcpServers ?? [],
      },
      { timeoutMs: Math.min(this.timeoutMs, 60_000) },
    )
    return { sessionId: options.sessionId, configOptions: result?.configOptions ?? [] }
  }

  /**
   * Set a session config option (approval policy, model) when the agent offers one.
   * Missing support is not an error: older agents simply do not advertise it.
   */
  async setConfigOption(sessionId, configId, value) {
    try {
      await this.request(
        'session/set_config_option',
        { sessionId, configId, value },
        { timeoutMs: Math.min(this.timeoutMs, 20_000) },
      )
      return true
    } catch (error) {
      this.log(`config option ${configId}=${value} not applied: ${error?.message ?? error}`)
      return false
    }
  }

  /**
   * Send one prompt and wait for the turn to end.
   * @param {{sessionId: string, text: string, signal?: AbortSignal, timeoutMs?: number, onUpdate?: (update: object) => void}} options
   */
  async prompt(options) {
    const state = {
      text: '',
      thinking: '',
      tools: new Map(),
      plan: null,
      usage: null,
      title: null,
    }
    const previous = this.current
    this.current = { state, onUpdate: options.onUpdate }
    try {
      const result = await this.request(
        'session/prompt',
        { sessionId: options.sessionId, prompt: [{ type: 'text', text: options.text }] },
        { timeoutMs: options.timeoutMs ?? this.timeoutMs, signal: options.signal },
      )
      return {
        text: state.text.trim(),
        thinking: state.thinking.trim(),
        stopReason: result?.stopReason ?? 'end_turn',
        usage: result?.usage ?? state.usage,
        tools: [...state.tools.values()].slice(0, 50),
        plan: state.plan,
        title: state.title,
      }
    } finally {
      this.current = previous
    }
  }

  /** Ask the agent to stop the current turn; the request settles with a stop reason. */
  cancel(sessionId) {
    try {
      this.#write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
    } catch {
      // The process is already gone; nothing to cancel.
    }
  }

  /** Stop the child and release every pending request. */
  async close() {
    if (!this.child || this.exited) return
    try {
      this.child.kill('SIGTERM')
    } catch {
      // already gone
    }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          this.child?.kill('SIGKILL')
        } catch {
          // ignore
        }
        resolve(null)
      }, 2000)
      timer.unref?.()
      this.child?.once('exit', () => {
        clearTimeout(timer)
        resolve(null)
      })
    })
  }
}
