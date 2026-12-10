# Changelog

All notable changes to `dsh-hermes-acp` are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Nothing yet.

## [0.2.0] — 2026-12-09

### Added
- `hermes_profiles`: the live Hermes roster (job, owns, refuses) read from `ROSTER.md`, cached five minutes.
- `hermes_agent`: one named profile in a single stored conversation (`agent:<profile>`), reused across DSH sessions and restarts.
- A `reset` option and host/profile guards so a stored conversation is never loaded onto a different profile or host.

### Changed
- Tool count in the DSH plugin and MCP shim is now six.

## [0.1.0] - 2026-12-09

The first public release. The bridge is usable end to end, local and over SSH.

### Added

- DSH plugin entry (`index.js`) registering four tools: `hermes_run`, `hermes_chat`, `hermes_sessions`, `hermes_status`.
- ACP client (`lib/acp.js`) for protocol version 1: `initialize`, `session/new`, `session/load`, `session/set_config_option`, `session/prompt`, and `session/cancel`, with JSON-RPC 2.0 framing over newline-delimited JSON.
- `session/update` fold for `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `usage_update`, and `session_info_update`.
- Automatic answers to `session/request_permission` (first `allow_once`, else `allow_always`, else cancelled) and JSON-RPC `-32601` for unknown client methods.
- Transport (`lib/transport.js`) for a local executable or `ssh -T` with `BatchMode=yes`, connect timeout, and keepalives.
- Strict allowlist validation of every argv element (`^[A-Za-z0-9._:@/+=-]+$`); the prompt travels on stdin and no shell is involved.
- Named persistent sessions (`lib/sessions.js`) stored in `$DSH_HOME/state/dsh-hermes-acp/sessions.json` with mode `0600`, atomic writes, live-child reuse, `session/load` restore, fallback to `session/new`, idle reaping, and a `maxChildren` cap.
- Configuration precedence: plugin row config, then environment (`HERMES_ACP_HOST`, `HERMES_ACP_PROFILE`, `HERMES_ACP_COMMAND`, `HERMES_ACP_APPROVAL`, `HERMES_ACP_TIMEOUT_S`), then `~/.dsh/hermes-acp.json`, then defaults.
- Approval modes `ask`, `edits`, and `none`, mapped to Hermes `edit_approval_policy` values `ask`, `workspace_session`, and `session`.
- MCP stdio server (`mcp/server.js`) exposing the same four tools to harnesses without a DSH plugin; `package.json` declares a `hermes-acp-mcp` bin, not yet published to npm.
- Secret-shaped redaction for tool results and log lines (`lib/redact.js`).
- Documentation: README, quickstart, design, protocol, security, and the plugin reference card.
- Tests for transport validation, session mapping, MCP framing, and an opt-in live bridge test.

### Known limitations

- ACP protocol version 1 only; the target must run `hermes acp`.
- Permission requests are answered by the bridge, never by a person.
- Text prompts only.
- No streaming of partial results into the DSH UI; updates are folded into the turn result.
- Aborting a tool call does not send `session/cancel`, so the far-side turn may continue.

## Release process

See [CONTRIBUTING.md](CONTRIBUTING.md#release-process). In short: gates green, `Unreleased` entries moved under a dated version heading, `package.json` bumped to match, then a `v<version>` tag. `npm test` and `npm run gate` must pass on the tagged commit.

[Unreleased]: https://github.com/aporb/dsh-hermes-acp/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/aporb/dsh-hermes-acp/releases/tag/v0.1.0
