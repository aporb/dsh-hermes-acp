/**
 * Session store and connection pool.
 *
 * Two shapes of work:
 *   - run():   one task, one fresh ACP session, process closed afterwards.
 *   - chat():  a named session that survives across calls. A live child is
 *              reused; after a restart the stored ACP session id is loaded.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { AcpClient } from './acp.js'
import { buildSpawnSpec, probeVersion } from './transport.js'

/** Durable name -> session map, written atomically. */
export class SessionStore {
  constructor(file) {
    this.file = file
    this.state = { version: 1, sessions: {} }
    this.load()
  }

  load() {
    if (!existsSync(this.file)) return
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object') {
        this.state = { version: 1, sessions: parsed.sessions }
      }
    } catch {
      // A corrupt store must not take the bridge down; start empty and rewrite on next use.
    }
  }

  persist() {
    mkdirSync(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.tmp`
    writeFileSync(temporary, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, this.file)
  }

  list() {
    return Object.entries(this.state.sessions)
      .map(([name, value]) => ({ name, ...value }))
      .sort((a, b) => String(b.lastUsed ?? '').localeCompare(String(a.lastUsed ?? '')))
  }

  get(name) {
    return this.state.sessions[name] ?? null
  }

  upsert(name, value) {
    this.state.sessions[name] = { ...(this.state.sessions[name] ?? {}), ...value }
    this.persist()
    return this.state.sessions[name]
  }

  remove(name) {
    const existed = Object.prototype.hasOwnProperty.call(this.state.sessions, name)
    if (existed) {
      delete this.state.sessions[name]
      this.persist()
    }
    return existed
  }
}

export class HermesBridge {
  /**
   * @param {ReturnType<import('./config.js').loadConfig>} config
   * @param {(line: string) => void} [log]
   */
  constructor(config, log = () => {}) {
    this.config = config
    this.log = log
    this.store = new SessionStore(config.stateFile)
    /** @type {Map<string, {client: AcpClient, sessionId: string, profile: string, cwd: string|undefined, lastUsed: number}>} */
    this.children = new Map()
    this.reaper = setInterval(() => this.#reap(), 30_000)
    this.reaper.unref?.()
  }

  #reap() {
    const now = Date.now()
    for (const [name, entry] of this.children) {
      if (entry.client.exited || now - entry.lastUsed > this.config.idleMs) {
        this.children.delete(name)
        void entry.client.close()
      }
    }
  }

  #spawn(profile, cwd) {
    const spec = buildSpawnSpec({ ...this.config, profile }, { cwd: cwd ?? this.config.cwd })
    return new AcpClient({ spec, timeoutMs: this.config.timeoutMs, log: this.log })
  }

  /**
   * Run one task in a fresh session and close it.
   * @param {{prompt: string, profile?: string, cwd?: string, approval?: string, timeoutMs?: number, signal?: AbortSignal}} request
   */
  async run(request) {
    if (typeof request.prompt !== 'string' || request.prompt.trim().length === 0) {
      throw new Error('prompt is required')
    }
    const approval = request.approval ?? this.config.approval
    const cwd = resolveCwd(request.cwd, this.config)
    const client = this.#spawn(request.profile ?? '', cwd)
    const started = Date.now()
    client.start()
    try {
      await client.initialize()
      const session = await client.newSession({ cwd })
      await client.setConfigOption(session.sessionId, 'edit_approval_policy', approvalValue(approval))
      const turn = await client.prompt({
        sessionId: session.sessionId,
        text: request.prompt,
        timeoutMs: request.timeoutMs ?? this.config.timeoutMs,
        signal: request.signal,
      })
      return {
        ...turn,
        sessionId: session.sessionId,
        profile: request.profile ?? this.config.profile ?? null,
        transport: this.config.host ? `ssh ${this.config.host}` : 'local',
        elapsedMs: Date.now() - started,
      }
    } catch (error) {
      throw decorate(error, this.config, client)
    } finally {
      await client.close()
    }
  }

  /**
   * Talk to one named Hermes agent profile, always in the same conversation.
   *
   * Every DSH session that calls the same profile lands in the same stored
   * session, so context accumulates instead of being re-explained. `default`
   * maps to Hermes's root profile (no `-p` flag).
   *
   * @param {{profile: string, prompt: string, reset?: boolean, approval?: string, timeoutMs?: number, signal?: AbortSignal}} request
   */
  async agent(request) {
    const requested = String(request.profile ?? '').trim()
    if (!requested) throw new Error('profile is required')
    const profile = requested === 'default' ? '' : requested
    const result = await this.chat({
      session: agentSessionName(requested),
      prompt: request.prompt,
      profile,
      approval: request.approval,
      reset: request.reset === true,
      timeoutMs: request.timeoutMs,
      signal: request.signal,
    })
    return { ...result, profile: requested }
  }

  /**
   * Send a message into a named session, creating or restoring it as needed.
   * @param {{session: string, prompt: string, profile?: string, cwd?: string, approval?: string, reset?: boolean, timeoutMs?: number, signal?: AbortSignal}} request
   */
  async chat(request) {
    const name = String(request.session ?? '').trim()
    if (!name) throw new Error('session is required')
    if (typeof request.prompt !== 'string' || request.prompt.trim().length === 0) {
      throw new Error('prompt is required')
    }

    const existing = this.children.get(name)
    if (request.reset && existing) {
      this.children.delete(name)
      await existing.client.close()
    }

    let entry = this.children.get(name)
    if (!entry || entry.client.exited) {
      entry = await this.#open(name, request)
      this.children.set(name, entry)
    }

    const approval = request.approval ?? this.config.approval
    await entry.client.setConfigOption(entry.sessionId, 'edit_approval_policy', approvalValue(approval))

    const started = Date.now()
    let turn
    try {
      turn = await entry.client.prompt({
        sessionId: entry.sessionId,
        text: request.prompt,
        timeoutMs: request.timeoutMs ?? this.config.timeoutMs,
        signal: request.signal,
      })
    } catch (error) {
      throw decorate(error, this.config, entry.client)
    }
    entry.lastUsed = Date.now()
    this.store.upsert(name, {
      acpSessionId: entry.sessionId,
      profile: entry.profile,
      host: this.config.host || null,
      cwd: entry.cwd ?? null,
      lastUsed: new Date(entry.lastUsed).toISOString(),
    })
    return {
      ...turn,
      session: name,
      sessionId: entry.sessionId,
      restored: entry.restored === true,
      profile: entry.profile || null,
      transport: this.config.host ? `ssh ${this.config.host}` : 'local',
      elapsedMs: Date.now() - started,
    }
  }

  async #open(name, request) {
    const live = [...this.children.values()].filter((entry) => !entry.client.exited)
    if (live.length >= this.config.maxChildren) {
      const oldest = live.sort((a, b) => a.lastUsed - b.lastUsed)[0]
      this.children.delete(this.#nameOf(oldest))
      await oldest.client.close()
    }

    const profile = request.profile ?? this.store.get(name)?.profile ?? ''
    const cwd = resolveCwd(request.cwd, this.config, this.store.get(name)?.cwd ?? undefined)
    const client = this.#spawn(profile, cwd)
    client.start()
    let sessionId
    let restored = false
    try {
      await client.initialize()
      const saved = this.store.get(name)
      const hostKey = this.config.host || null
      const hostMatches = !saved?.host || saved.host === hostKey
      const savedProfile = saved?.profile ?? ''
      const profileMatches = savedProfile === (profile ?? '')
      if (!request.reset && saved?.acpSessionId && hostMatches && profileMatches) {
        try {
          await client.loadSession({ sessionId: saved.acpSessionId, cwd })
          sessionId = saved.acpSessionId
          restored = true
        } catch (error) {
          this.log(`session/load unsupported or failed for ${name}; starting a new session: ${error?.message ?? error}`)
        }
      }
      if (!sessionId) {
        const session = await client.newSession({ cwd })
        sessionId = session.sessionId
        restored = false
      }
    } catch (error) {
      await client.close()
      throw decorate(error, this.config, client)
    }
    const now = Date.now()
    this.store.upsert(name, {
      acpSessionId: sessionId,
      profile: profile || null,
      host: this.config.host || null,
      cwd: cwd ?? null,
      restored,
      lastUsed: new Date(now).toISOString(),
    })
    return { client, sessionId, profile, cwd, lastUsed: now, restored }
  }

  #nameOf(entry) {
    for (const [name, value] of this.children) if (value === entry) return name
    return ''
  }

  /** @param {{action?: 'list'|'delete', session?: string}} [request] */
  sessions(request = {}) {
    const action = request.action ?? 'list'
    if (action === 'delete') {
      const name = String(request.session ?? '').trim()
      if (!name) throw new Error('session is required for delete')
      const live = this.children.get(name)
      if (live) {
        this.children.delete(name)
        void live.client.close()
      }
      const existed = this.store.remove(name)
      return { ok: true, removed: existed, session: name }
    }
    return {
      ok: true,
      sessions: this.store.list().map((session) => ({
        ...session,
        live: this.children.has(session.name),
      })),
    }
  }

  /** @param {{probe?: boolean}} [options] */
  async status(options = {}) {
    const probe = options.probe !== false
    const version = probe ? await probeVersion(this.config) : null
    return {
      ok: true,
      configPath: this.config.configPath,
      transport: this.config.host ? `ssh ${this.config.host}` : 'local',
      profile: this.config.profile || null,
      approval: this.config.approval,
      timeoutMs: this.config.timeoutMs,
      children: [...this.children.keys()],
      sessions: this.store.list().length,
      hermes: version,
    }
  }

  async close() {
    clearInterval(this.reaper)
    const closing = [...this.children.values()].map((entry) => entry.client.close())
    this.children.clear()
    await Promise.allSettled(closing)
  }
}

/** The one canonical conversation name for a Hermes profile. */
export function agentSessionName(profile) {
  const name = String(profile ?? '').trim() || 'default'
  return `agent:${name}`
}

/** Human approval mode -> Hermes config option value. */
export function approvalValue(mode) {
  switch (mode) {
    case 'ask':
      return 'ask'
    case 'none':
      return 'session'
    case 'edits':
      return 'workspace_session'
    default:
      throw new Error(`approval must be ask, edits, or none; got ${mode}`)
  }
}

/** Attach the far side's stderr tail so a failure says something actionable. */
function decorate(error, config, client) {
  const detail = actionable(client?.stderrTail?.() ?? '')
  const where = config.host ? `ssh ${config.host}` : 'local hermes'
  const message = String(error?.message ?? error)
  const wrapped = new Error(`${message} [${where}]${detail ? `\n${detail}` : ''}`)
  wrapped.code = error?.code ?? 'BRIDGE_ERROR'
  return wrapped
}

/** Keep only the lines that explain a failure, not the agent's startup chatter. */
function actionable(stderr) {
  const lines = String(stderr)
    .split('\n')
    .map((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trim())
    .filter(Boolean)
  const interesting = lines.filter((line) =>
    /error|warn|traceback|exception|denied|refused|invalid|failed/i.test(line),
  )
  const chosen = (interesting.length > 0 ? interesting : lines).slice(-4)
  return chosen.join('\n').slice(0, 1200)
}

/** Where the agent will look for files: request > config > saved session > a path that exists there. */
function resolveCwd(requested, config, saved) {
  if (typeof requested === 'string' && requested.length > 0) return requested
  if (typeof saved === 'string' && saved.length > 0 && !config.host) return saved
  if (config.cwd) return config.cwd
  return config.host ? config.remoteCwd : process.cwd()
}
