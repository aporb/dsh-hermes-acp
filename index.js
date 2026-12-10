/**
 * DeepSeek Harness plugin: Hermes over ACP.
 *
 * Registers four model-facing tools and owns one bridge instance. The plugin
 * imports nothing from the dsh packages, so it loads in any profile: it talks to
 * the far side over the Agent Client Protocol and answers with ordinary data.
 */
import { loadConfig } from './lib/config.js'
import { HermesBridge } from './lib/sessions.js'
import { createTools, invokeTool } from './lib/tools.js'
import { redact } from './lib/redact.js'

export const inject = ['tools']

export const name = 'dsh-hermes-acp'

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx, config = {}) {
  const resolved = loadConfig(config ?? {})
  const bridge = new HermesBridge(resolved, (line) => ctx.logger?.debug?.(line))

  ctx.effect(() => () => {
    void bridge.close()
  })

  for (const tool of createTools(bridge, resolved)) {
    ctx.tools.register({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(redact(value), null, 2) }],
      },
      timeoutMs: tool.timeoutMs,
      execute: (args, exec) => invokeTool(tool, args, exec?.signal),
    })
  }
}
