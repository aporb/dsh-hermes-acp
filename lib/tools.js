/**
 * Tool metadata and handlers shared by the DSH plugin and the MCP server, so the
 * two surfaces can never drift apart.
 */
import { listProfiles } from './profiles.js'
import { redact } from './redact.js'

/**
 * @param {import('./sessions.js').HermesBridge} bridge
 * @param {ReturnType<import('./config.js').loadConfig>} config
 */
export function createTools(bridge, config) {
  return [
    {
      name: 'hermes_profiles',
      description:
        'List the Hermes agent profiles this bridge can address, with each one\'s job, what it owns, and what it refuses. Read live from Hermes\'s own ROSTER.md. Call this before choosing a profile for hermes_agent.',
      annotations: { readOnlyHint: true },
      parameters: objectParams({
        refresh: { type: 'boolean', description: 'Bypass the five-minute cache.' },
      }),
      timeoutMs: 30_000,
      invoke: (args) => listProfiles(config, { refresh: args.refresh === true }),
    },
    {
      name: 'hermes_agent',
      description:
        'Talk to one named Hermes agent profile in its single persistent conversation. Every call with the same profile continues the same stored session, across DSH sessions and harness restarts, so context accumulates; use this instead of hermes_run for repeat work with an agent. Call hermes_profiles first to pick the right profile.',
      parameters: objectParams({
        profile: { type: 'string', description: "A profile name returned by hermes_profiles." },
        prompt: { type: 'string', description: 'What to say to that agent in this turn.' },
        reset: { type: 'boolean', description: 'Discard the stored conversation and start it over under the same profile.' },
        approval: { type: 'string', enum: ['ask', 'edits', 'none'], description: 'Approval mode for this turn.' },
        timeout_s: { type: 'number', description: 'Deadline in seconds for this turn.' },
      }),
      timeoutMs: config.timeoutMs + 15_000,
      invoke: (args, signal) => bridge.agent({
        profile: args.profile,
        prompt: args.prompt,
        reset: args.reset === true,
        approval: text(args.approval),
        timeoutMs: secondsToMs(args.timeout_s, config.timeoutMs),
        signal,
      }),
    },
    {
      name: 'hermes_run',
      description:
        'Delegate one task to a Hermes Agent and return its answer. Starts a fresh Hermes session, runs the task to completion, and closes it; nothing is kept for a follow-up. Use it for a self-contained job on the Hermes machine.',
      parameters: objectParams({
        prompt: { type: 'string', description: 'The task or question for Hermes, self-contained and explicit about the expected output.' },
        profile: { type: 'string', description: 'Hermes profile to run as. Omit to use the configured default profile.' },
        cwd: { type: 'string', description: 'Working directory on the Hermes machine. Omit to use its own default.' },
        approval: {
          type: 'string',
          enum: ['ask', 'edits', 'none'],
          description: "How Hermes treats its own tool approvals: 'ask' prompts (and this bridge answers allow-once), 'edits' auto-approves workspace edits, 'none' never asks.",
        },
        timeout_s: { type: 'number', description: 'Deadline in seconds.' },
      }),
      timeoutMs: config.timeoutMs + 15_000,
      invoke: (args, signal) => bridge.run({
        prompt: args.prompt,
        profile: text(args.profile),
        cwd: text(args.cwd),
        approval: text(args.approval),
        timeoutMs: secondsToMs(args.timeout_s, config.timeoutMs),
        signal,
      }),
    },
    {
      name: 'hermes_chat',
      description:
        'Send a message into a named, persistent Hermes session. The first call creates it; later calls continue it, even after a restart, so context accumulates. Use it for multi-turn work with one Hermes agent.',
      parameters: objectParams({
        session: { type: 'string', description: 'Stable name for this conversation, e.g. a project or topic. Reuse it to continue.' },
        prompt: { type: 'string', description: 'What to say to Hermes in this turn.' },
        profile: { type: 'string', description: 'Hermes profile for a brand-new session. Ignored once the session exists.' },
        approval: { type: 'string', enum: ['ask', 'edits', 'none'], description: 'Approval mode for this turn.' },
        reset: { type: 'boolean', description: 'Discard the stored session and start over under the same name.' },
        timeout_s: { type: 'number', description: 'Deadline in seconds for this turn.' },
      }),
      timeoutMs: config.timeoutMs + 15_000,
      invoke: (args, signal) => bridge.chat({
        session: args.session,
        prompt: args.prompt,
        profile: text(args.profile),
        approval: text(args.approval),
        reset: args.reset === true,
        timeoutMs: secondsToMs(args.timeout_s, config.timeoutMs),
        signal,
      }),
    },
    {
      name: 'hermes_sessions',
      description: 'List the named Hermes conversations this bridge keeps, or delete one by name. Read-only unless action is delete.',
      annotations: { readOnlyHint: false, destructiveHint: true },
      parameters: objectParams({
        action: { type: 'string', enum: ['list', 'delete'], description: "Defaults to 'list'." },
        session: { type: 'string', description: 'Session name; required for delete.' },
      }),
      timeoutMs: 20_000,
      invoke: (args) => bridge.sessions({ action: args.action, session: args.session }),
    },
    {
      name: 'hermes_status',
      description: 'Report the bridge configuration source, transport, approval mode, stored sessions, and whether the far side answers (`hermes --version`).',
      annotations: { readOnlyHint: true },
      parameters: objectParams({
        probe: { type: 'boolean', description: 'Set false to skip the live version probe. Default true.' },
      }),
      timeoutMs: 20_000,
      invoke: (args) => bridge.status({ probe: args.probe !== false }),
    },
  ]
}

/**
 * Run one tool and always return data, never throw.
 * @param {{invoke: (args: object, signal?: AbortSignal) => Promise<object>}} tool
 * @param {object} args
 * @param {AbortSignal} [signal]
 */
export async function invokeTool(tool, args, signal) {
  try {
    const result = await tool.invoke(args ?? {}, signal)
    return { ok: true, ...sanitize(result) }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: error?.code ?? 'BRIDGE_ERROR',
        message: String(error?.message ?? error).slice(0, 2000),
      },
    }
  }
}

/** JSON Schema object under the closed keyword subset used by dsh-tools. */
export function objectParams(properties) {
  return { type: 'object', properties, additionalProperties: false }
}

function text(value) {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function secondsToMs(seconds, fallbackMs) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return fallbackMs
  return Math.min(Math.floor(seconds * 1000), fallbackMs)
}

function sanitize(result) {
  const redacted = redact(result)
  return redacted && typeof redacted === 'object' ? redacted : { value: redacted }
}
