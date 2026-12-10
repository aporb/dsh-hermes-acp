/**
 * Process transport for a Hermes ACP child.
 *
 * One place decides how an ACP server is reached: a direct executable on this
 * machine, or `ssh -T <host> hermes -p <profile> acp`. Every value that becomes
 * an argv element is validated against a strict allowlist first, so a config
 * file can never smuggle shell syntax into the remote command.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Raised when configuration would produce an unsafe or unusable process. */
export class TransportConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'TransportConfigError'
  }
}

/** Host labels, profile names and executable paths: no spaces, no shell metacharacters. */
const SAFE_TOKEN = /^[A-Za-z0-9._:@/+~=-]+$/

/**
 * Validate every argv element.
 * @param {string[]} values
 * @param {string} what human-readable field name for the error
 */
function assertSafe(values, what) {
  for (const value of values) {
    if (typeof value !== 'string' || value.length === 0 || !SAFE_TOKEN.test(value)) {
      throw new TransportConfigError(
        `${what} must match ${SAFE_TOKEN} (no spaces, quotes, or shell metacharacters): ${JSON.stringify(value)}`,
      )
    }
  }
}

/**
 * Build the argv for one ACP connection.
 *
 * @param {object} config resolved bridge config
 * @param {{cwd?: string}} [options]
 * @returns {{command: string, args: string[], cwd?: string, label: string}}
 */
export function buildSpawnSpec(config, options = {}) {
  const executable = config.command || 'hermes'
  const acpArgs = Array.isArray(config.acpArgs) ? config.acpArgs : ['acp', '--accept-hooks']
  const remote = [executable]
  if (config.profile) remote.push('-p', config.profile)
  remote.push(...acpArgs)

  assertSafe([executable], 'command')
  assertSafe(acpArgs, 'acpArgs')
  if (config.profile) assertSafe([config.profile], 'profile')

  if (config.host) {
    assertSafe([config.host], 'host')
    const sshArgs = Array.isArray(config.sshArgs) ? config.sshArgs : []
    return {
      command: 'ssh',
      args: [
        '-T',
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=10',
        '-o', 'ServerAliveInterval=15',
        '-o', 'ServerAliveCountMax=4',
        ...sshArgs,
        config.host,
        ...remote,
      ],
      cwd: options.cwd,
      label: `ssh ${config.host} ${remote.join(' ')}`,
    }
  }

  return {
    command: remote[0],
    args: remote.slice(1),
    cwd: options.cwd,
    label: remote.join(' '),
  }
}

/**
 * Run one read-only command on the far side (or locally) and return its output.
 * Every argv element passes the same allowlist as an ACP spawn.
 *
 * @param {object} config
 * @param {string[]} argv
 * @param {{timeoutMs?: number, maxBuffer?: number}} [options]
 */
export async function execRemote(config, argv, options = {}) {
  if (!Array.isArray(argv) || argv.length === 0) {
    throw new TransportConfigError('argv must be a non-empty array')
  }
  assertSafe(argv, 'command')
  const command = config.host ? 'ssh' : argv[0]
  const args = config.host
    ? ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', config.host, ...argv]
    : argv.slice(1)
  return execFileAsync(command, args, {
    timeout: options.timeoutMs ?? 15_000,
    maxBuffer: options.maxBuffer ?? 256 * 1024,
  })
}

/**
 * Ask the far side what version it runs, without opening an ACP session.
 * Used by `hermes_status`; failures are returned, never thrown.
 *
 * @param {object} config resolved bridge config
 * @param {{timeoutMs?: number}} [options]
 */
export async function probeVersion(config, options = {}) {
  const executable = config.command || 'hermes'
  const args = []
  if (config.profile) args.push('-p', config.profile)
  args.push('--version')
  const timeout = options.timeoutMs ?? 10_000
  try {
    const result = config.host
      ? await execFileAsync(
          'ssh',
          ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', config.host, executable, ...args],
          { timeout, maxBuffer: 64 * 1024 },
        )
      : await execFileAsync(executable, args, { timeout, maxBuffer: 64 * 1024 })
    return {
      ok: true,
      version: String(result.stdout || '').trim().split('\n')[0] || null,
      transport: config.host ? `ssh ${config.host}` : 'local',
      elapsedMs: null,
    }
  } catch (error) {
    return {
      ok: false,
      version: null,
      transport: config.host ? `ssh ${config.host}` : 'local',
      error: error?.code === 'ETIMEDOUT' ? 'timed out' : String(error?.message ?? error).slice(0, 400),
    }
  }
}
