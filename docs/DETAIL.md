# Hermes over ACP

Call a Hermes Agent from a DeepSeek Harness session. The bridge speaks the Agent
Client Protocol (ACP) to a `hermes acp` process, either on this machine or across
SSH on another one, and exposes the conversation as ordinary DSH tools.

## What you get

| Tool | What it does |
| --- | --- |
| `hermes_profiles` | The live roster from Hermes's ROSTER.md: job, owns, refuses per profile. |
| `hermes_agent` | One named profile in its single stored conversation, reused by every DSH session. |
| `hermes_run` | One task in a fresh Hermes session; the answer comes back and the session closes. |
| `hermes_chat` | A named session that keeps its context across calls and across restarts. |
| `hermes_sessions` | List or delete the named sessions this bridge keeps. |
| `hermes_status` | Configuration source, transport, approval mode, and a live `hermes --version` probe. |

The same six tools are also served by `hermes-acp-mcp` over MCP stdio, so a
harness other than DSH can use the bridge without the plugin.

## Requirements

- DeepSeek Harness 0.2.x with the Tools service (any shipped profile).
- Hermes Agent with `hermes acp` (ACP 1.0). Run `hermes acp --check` first.
- For a remote Hermes: key-based SSH that works without a prompt in a
  non-interactive shell (`BatchMode=yes`). The bridge never asks for a password.

## Configuration

The bridge reads `~/.dsh/hermes-acp.json` (or `$DSH_HOME/hermes-acp.json`, or
the file named by `$HERMES_ACP_CONFIG`). A local-only setup needs no file at all.

| Key | Default | Meaning |
| --- | --- | --- |
| `host` | none | SSH destination. Omit to run `hermes` on this machine. |
| `profile` | none | Hermes profile (`hermes -p <profile> acp`). |
| `command` | `hermes` | Executable name on the far side. |
| `remoteCwd` | `/tmp` | Working directory when `host` is set and no `cwd` is given; it must exist on the far side. |
| `approval` | `edits` | `ask`, `edits`, or `none` — Hermes's own tool approvals. |
| `timeoutMs` | `300000` | Per-turn deadline. |
| `idleMs` | `600000` | Close an idle ACP child after this long. |
| `maxChildren` | `4` | Live ACP children before the oldest idle one is closed. |

Environment variables override the file (`HERMES_ACP_HOST`, `HERMES_ACP_PROFILE`,
`HERMES_ACP_COMMAND`, `HERMES_ACP_APPROVAL`, `HERMES_ACP_TIMEOUT_S`), and the
plugin row's own `config` overrides both.

## Behavior and limits

- One `hermes_run` call is one ACP session. Nothing is stored for a follow-up;
  use `hermes_chat` when the work continues.
- A chat reuses a live child process. After a harness restart it calls
  `session/load`; if the far side cannot load that session, it starts a new one
  and says so in the result.
- Hermes's own permission requests are answered allow-once. With
  `approval: none`, Hermes stops asking altogether.
- The prompt travels on stdin, never as an SSH command-line argument, and every
  argv element is validated against a strict allowlist. No shell is involved.
- Long turns are bounded by `timeoutMs`; a timeout returns an error result and
  the agent's turn continues.
