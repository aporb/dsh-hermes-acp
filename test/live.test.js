import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../lib/config.js'
import { HermesBridge } from '../lib/sessions.js'
import { listProfiles } from '../lib/profiles.js'

const enabled = process.env.HERMES_ACP_LIVE === '1'

/**
 * Opt-in integration proof against a real Hermes reached by the environment:
 *   HERMES_ACP_LIVE=1 HERMES_ACP_HOST=workstation npm test
 * or, locally, HERMES_ACP_LIVE=1 with `hermes` on PATH.
 */
test('live Hermes answers one-shot and continues a chat session', { skip: !enabled && 'set HERMES_ACP_LIVE=1' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-acp-live-'))
  const config = loadConfig({ stateDir: dir }, { ...process.env, HERMES_ACP_TIMEOUT_S: '180', HERMES_ACP_APPROVAL: 'none' })
  const bridge = new HermesBridge(config)
  try {
    const run = await bridge.run({ prompt: 'Reply with exactly: BRIDGE-OK', timeoutMs: 180_000 })
    assert.match(run.text, /BRIDGE-OK/, `one-shot reply: ${JSON.stringify(run)}`)
    assert.ok(run.sessionId)
    assert.equal(run.stopReason, 'end_turn')

    const first = await bridge.chat({ session: 'live-selftest', prompt: 'Remember the word: LIGHTHOUSE. Reply with exactly: STORED', timeoutMs: 180_000 })
    assert.match(first.text, /STORED/, `chat first reply: ${JSON.stringify(first)}`)

    const second = await bridge.chat({ session: 'live-selftest', prompt: 'What word did I ask you to remember? Reply with only that word.', timeoutMs: 180_000 })
    assert.match(second.text, /LIGHTHOUSE/i, `chat continuation: ${JSON.stringify(second)}`)

    const firstAgent = await bridge.agent({ profile: 'default', prompt: 'Reply with exactly: AGENT-OK', timeoutMs: 180_000 })
    assert.match(firstAgent.text, /AGENT-OK/, `agent first reply: ${JSON.stringify(firstAgent)}`)
    assert.equal(firstAgent.session, 'agent:default')

    const secondAgent = await bridge.agent({ profile: 'default', prompt: 'Reply with exactly: AGENT-AGAIN', timeoutMs: 180_000 })
    assert.match(secondAgent.text, /AGENT-AGAIN/)
    assert.equal(secondAgent.sessionId, firstAgent.sessionId, 'the agent conversation must be reused')

    const roster = await listProfiles(config, { refresh: true })
    assert.equal(roster.count, 14)

    const status = await bridge.status()
    assert.equal(status.hermes.ok, true)
    assert.ok(status.sessions >= 1)
  } finally {
    await bridge.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
