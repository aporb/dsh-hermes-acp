/**
 * Bridge configuration.
 *
 * Precedence: explicit plugin config > environment variables > ~/.dsh/hermes-acp.json
 * > defaults. Nothing here ever writes a secret into a log line or a tool result.
 */
import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** @typedef {'ask'|'edits'|'none'} ApprovalMode */

export const APPROVAL_VALUES = {
  ask: 'ask',
  edits: 'workspace_session',
  none: 'session',
}

/** @returns {string} the dsh home directory, honouring DSH_HOME */
export function dshHome(env = process.env) {
  return env.DSH_HOME ? resolve(env.DSH_HOME) : join(homedir(), '.dsh')
}

/** @returns {string} the config file that carries machine-specific settings */
export function configPath(env = process.env) {
  return env.HERMES_ACP_CONFIG ? resolve(env.HERMES_ACP_CONFIG) : join(dshHome(env), 'hermes-acp.json')
}

function asString(value, fallback) {
  return typeof value === 'string' ? value : fallback
}

function asPositiveInt(value, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback
}

function readFileConfig(env) {
  const path = configPath(env)
  if (!existsSync(path)) return { path, values: {} }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return { path, values: parsed && typeof parsed === 'object' ? parsed : {} }
  } catch (error) {
    throw new Error(`cannot read ${path}: ${error.message}`)
  }
}

/**
 * Resolve the effective configuration.
 * @param {Record<string, unknown>} [overrides] plugin row config
 * @param {NodeJS.ProcessEnv} [env]
 */
export function loadConfig(overrides = {}, env = process.env) {
  const file = readFileConfig(env)
  const merged = {
    ...file.values,
    ...(env.HERMES_ACP_HOST ? { host: env.HERMES_ACP_HOST } : {}),
    ...(env.HERMES_ACP_PROFILE ? { profile: env.HERMES_ACP_PROFILE } : {}),
    ...(env.HERMES_ACP_COMMAND ? { command: env.HERMES_ACP_COMMAND } : {}),
    ...(env.HERMES_ACP_APPROVAL ? { approval: env.HERMES_ACP_APPROVAL } : {}),
    ...(env.HERMES_ACP_TIMEOUT_S ? { timeoutMs: Number(env.HERMES_ACP_TIMEOUT_S) * 1000 } : {}),
    ...normalizeOverrides(overrides),
  }

  const approval = asString(merged.approval, 'edits')
  if (!(approval in APPROVAL_VALUES)) {
    throw new Error(`approval must be one of ${Object.keys(APPROVAL_VALUES).join(', ')}; got ${approval}`)
  }

  const stateDir = asString(merged.stateDir, join(dshHome(env), 'state', 'dsh-hermes-acp'))
  return {
    configPath: file.path,
    host: asString(merged.host, '').trim(),
    profile: asString(merged.profile, '').trim(),
    command: asString(merged.command, 'hermes').trim(),
    acpArgs: Array.isArray(merged.acpArgs) ? merged.acpArgs.map(String) : ['acp', '--accept-hooks'],
    sshArgs: Array.isArray(merged.sshArgs) ? merged.sshArgs.map(String) : [],
    approval,
    approvalOption: APPROVAL_VALUES[approval],
    timeoutMs: asPositiveInt(merged.timeoutMs, 300_000),
    idleMs: asPositiveInt(merged.idleMs, 600_000),
    maxChildren: asPositiveInt(merged.maxChildren, 4),
    cwd: asString(merged.cwd, '') || undefined,
    remoteCwd: asString(merged.remoteCwd, '/tmp'),
    stateDir,
    stateFile: join(stateDir, 'sessions.json'),
  }
}

/** Keep only the plugin row's own fields; undefined values never override a file value. */
function normalizeOverrides(overrides) {
  const allowed = [
    'host',
    'profile',
    'command',
    'acpArgs',
    'sshArgs',
    'approval',
    'timeoutMs',
    'idleMs',
    'maxChildren',
    'cwd',
    'remoteCwd',
    'stateDir',
  ]
  const result = {}
  for (const key of allowed) {
    if (overrides?.[key] !== undefined) result[key] = overrides[key]
  }
  return result
}
