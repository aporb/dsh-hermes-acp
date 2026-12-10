/**
 * Public library surface, used by both the DSH plugin and the MCP server.
 */
export { AcpClient, AcpError } from './acp.js'
export { buildSpawnSpec, execRemote, probeVersion, TransportConfigError } from './transport.js'
export { loadConfig, configPath, dshHome, APPROVAL_VALUES } from './config.js'
export { HermesBridge, SessionStore, agentSessionName, approvalValue } from './sessions.js'
export { redact, redactText } from './redact.js'
export { listProfiles, parseRoster, clearProfileCache } from './profiles.js'
export { createTools, invokeTool } from './tools.js'
