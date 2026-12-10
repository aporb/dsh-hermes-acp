import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStore, approvalValue } from '../lib/sessions.js'
import { loadConfig } from '../lib/config.js'

test('session store round-trips entries and removes them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-acp-store-'))
  try {
    const file = join(dir, 'nested', 'sessions.json')
    const store = new SessionStore(file)
    assert.deepEqual(store.list(), [])
    store.upsert('alpha', { acpSessionId: 's-1', profile: 'work', lastUsed: '2026-01-01T00:00:00.000Z' })
    store.upsert('beta', { acpSessionId: 's-2', profile: null })

    const reopened = new SessionStore(file)
    assert.equal(reopened.get('alpha').acpSessionId, 's-1')
    assert.equal(reopened.list().length, 2)
    assert.equal(reopened.remove('alpha'), true)
    assert.equal(reopened.remove('alpha'), false)
    assert.equal(new SessionStore(file).list().length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a corrupt store starts empty instead of throwing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-acp-corrupt-'))
  try {
    const file = join(dir, 'sessions.json')
    assert.doesNotThrow(() => {
      const store = new SessionStore(file)
      store.upsert('x', { acpSessionId: 's' })
    })
    const store = new SessionStore(file)
    assert.equal(store.list().length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('approval modes map to Hermes config option values', () => {
  assert.equal(approvalValue('ask'), 'ask')
  assert.equal(approvalValue('edits'), 'workspace_session')
  assert.equal(approvalValue('none'), 'session')
  assert.throws(() => approvalValue('yolo'))
})

test('config defaults are safe for a local-only install', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-acp-config-'))
  try {
    const config = loadConfig({}, { DSH_HOME: dir })
    assert.equal(config.host, '')
    assert.equal(config.command, 'hermes')
    assert.equal(config.approval, 'edits')
    assert.equal(config.timeoutMs, 300_000)
    assert.equal(config.stateFile, join(dir, 'state', 'dsh-hermes-acp', 'sessions.json'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('environment overrides the file and an unknown approval is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-acp-env-'))
  try {
    const config = loadConfig({}, {
      DSH_HOME: dir,
      HERMES_ACP_HOST: 'workstation',
      HERMES_ACP_APPROVAL: 'none',
      HERMES_ACP_TIMEOUT_S: '42',
    })
    assert.equal(config.host, 'workstation')
    assert.equal(config.approval, 'none')
    assert.equal(config.timeoutMs, 42_000)
    assert.throws(() => loadConfig({}, { DSH_HOME: dir, HERMES_ACP_APPROVAL: 'never' }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
