import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const SERVER = resolve(import.meta.dirname, '..', 'mcp', 'server.js')

/** Start the MCP server with a config whose Hermes executable cannot exist. */
function startServer(dir) {
  const configFile = join(dir, 'hermes-acp.json')
  writeFileSync(configFile, JSON.stringify({ command: 'hermes-acp-test-absent' }))
  const child = spawn(process.execPath, [SERVER], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, HERMES_ACP_CONFIG: configFile, DSH_HOME: dir },
  })
  const lines = []
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const parts = buffer.split('\n')
    buffer = parts.pop() ?? ''
    for (const part of parts) if (part.trim()) lines.push(JSON.parse(part))
  })
  return { child, lines }
}

/** Wait until the predicate sees a message, or fail after a deadline. */
async function until(lines, predicate, timeoutMs = 8000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const found = lines.find(predicate)
    if (found) return found
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`timed out; saw: ${JSON.stringify(lines).slice(0, 800)}`)
}

test('MCP server initializes, lists six tools, and calls status without a live Hermes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-acp-mcp-'))
  const { child, lines } = startServer(dir)
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`)
  try {
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } })
    const initialized = await until(lines, (m) => m.id === 1)
    assert.equal(initialized.result.serverInfo.name, 'dsh-hermes-acp-mcp')

    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const listed = await until(lines, (m) => m.id === 2)
    const names = listed.result.tools.map((tool) => tool.name).sort()
    assert.deepEqual(names, ['hermes_agent', 'hermes_chat', 'hermes_profiles', 'hermes_run', 'hermes_sessions', 'hermes_status'])
    assert.equal(listed.result.tools[0].inputSchema.type, 'object')

    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hermes_status', arguments: {} } })
    const called = await until(lines, (m) => m.id === 3, 15000)
    assert.equal(called.result.isError, false)
    const payload = JSON.parse(called.result.content[0].text)
    assert.equal(payload.ok, true)
    assert.equal(payload.hermes.ok, false)
    assert.equal(payload.transport, 'local')
  } finally {
    child.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  }
})
