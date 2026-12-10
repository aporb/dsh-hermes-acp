#!/usr/bin/env node
/**
 * MCP server that exposes the same Hermes bridge tools over stdio, so any MCP
 * client (Claude Code, Codex, Zed, another harness) can delegate to Hermes.
 *
 * Protocol: JSON-RPC 2.0, one JSON message per line. stdout carries protocol
 * only; diagnostics go to stderr.
 */
import { createInterface } from 'node:readline'
import { loadConfig } from '../lib/config.js'
import { HermesBridge } from '../lib/sessions.js'
import { createTools, invokeTool } from '../lib/tools.js'

const SERVER = { name: 'dsh-hermes-acp-mcp', version: '0.2.0' }
const PROTOCOL_VERSION = '2025-06-18'

const config = loadConfig({})
const bridge = new HermesBridge(config, (line) => process.stderr.write(`${line}\n`))
const tools = createTools(bridge, config)
const byName = new Map(tools.map((tool) => [tool.name, tool]))

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let message
  try {
    message = JSON.parse(trimmed)
  } catch {
    process.stderr.write(`ignoring non-JSON input: ${trimmed.slice(0, 200)}\n`)
    return
  }
  void handle(message)
})
rl.on('close', () => void shutdown())

process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())

/**
 * @param {{id?: number|string, method?: string, params?: object}} message
 */
async function handle(message) {
  if (message.id === undefined || !message.method) return
  try {
    switch (message.method) {
      case 'initialize':
        return send(message.id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER,
        })
      case 'ping':
        return send(message.id, {})
      case 'tools/list':
        return send(message.id, {
          tools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.parameters,
            ...(tool.annotations ? { annotations: tool.annotations } : {}),
          })),
        })
      case 'tools/call': {
        const name = message.params?.name
        const tool = byName.get(name)
        if (!tool) {
          return sendError(message.id, -32602, `unknown tool: ${String(name)}`)
        }
        const result = await invokeTool(tool, message.params?.arguments ?? {})
        return send(message.id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: result.ok === false,
          ...(result.ok === false ? {} : {}),
        })
      }
      default:
        return sendError(message.id, -32601, `method not found: ${message.method}`)
    }
  } catch (error) {
    return sendError(message.id, -32603, String(error?.message ?? error))
  }
}

function send(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
}

function sendError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`)
}

async function shutdown() {
  await bridge.close()
  process.exit(0)
}
