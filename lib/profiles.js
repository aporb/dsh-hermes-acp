/**
 * Live profile catalog, read from Hermes's own routing file.
 *
 * ROSTER.md is the canonical list of profiles and what each may and may not do.
 * Reading it (instead of hard-coding names) means the catalog follows the fleet
 * when a profile is added or a charter changes.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { execRemote } from './transport.js'

const ROSTER_RELATIVE = '~/.hermes/profiles/ROSTER.md'
const CACHE_MS = 5 * 60 * 1000
const cache = new Map()

/**
 * @typedef {{name: string, voice: string, job: string, owns: string, refuses: string}} ProfileRow
 */

/**
 * @param {ReturnType<import('./config.js').loadConfig>} config
 * @param {{refresh?: boolean}} [options]
 * @returns {Promise<{profiles: ProfileRow[], source: string, readAt: string, count: number}>}
 */
export async function listProfiles(config, options = {}) {
  const key = config.host || 'local'
  const hit = cache.get(key)
  if (!options.refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value

  const text = await readRoster(config)
  const profiles = parseRoster(text)
  if (profiles.length === 0) {
    throw new Error('ROSTER.md was read but no profile rows were found; Hermes may have changed its format')
  }
  const value = {
    profiles,
    source: config.host ? `ssh ${config.host}:${ROSTER_RELATIVE}` : ROSTER_RELATIVE,
    readAt: new Date().toISOString(),
    count: profiles.length,
  }
  cache.set(key, { at: Date.now(), value })
  return value
}

/** Drop the cached roster; used by tests and by `refresh`. */
export function clearProfileCache() {
  cache.clear()
}

async function readRoster(config) {
  if (!config.host) {
    return readFileSync(join(homedir(), '.hermes', 'profiles', 'ROSTER.md'), 'utf8')
  }
  const result = await execRemote(config, ['cat', ROSTER_RELATIVE], { timeoutMs: 15_000 })
  return String(result.stdout ?? '')
}

/**
 * Parse the markdown table under "The fourteen".
 * @param {string} text
 * @returns {ProfileRow[]}
 */
export function parseRoster(text) {
  const rows = []
  for (const line of String(text).split('\n')) {
    if (!line.trim().startsWith('|')) continue
    if (/^\|\s*-/.test(line)) continue
    const cells = line.split('|').map((cell) => cell.trim())
    if (cells.length < 7) continue
    const rawName = cells[1].replace(/\*\*/g, '').trim()
    const name = rawName.split(/[\s(]/)[0]
    if (!name || /^profile$/i.test(name) || /^the /i.test(rawName)) continue
    rows.push({
      name,
      voice: cells[2],
      job: cells[3],
      owns: cells[4],
      refuses: cells[5],
    })
  }
  return rows
}
