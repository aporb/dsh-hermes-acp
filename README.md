# dsh-hermes-acp

Bridge a DeepSeek Harness (DSH) session to a Hermes Agent over the Agent Client Protocol (ACP). Works locally, and across SSH to another machine such as a workstation on a private network or tailnet.

- **DSH** is where you plan, edit files, review diffs, and decide.
- **Hermes** is where long work runs: its own skills, memory, MCP servers, and model routing.
- **ACP** is the link: JSON-RPC 2.0 over newline-delimited JSON on a process's stdin/stdout. No shared folder, no HTTP service to expose, no custom file protocol.

## Why a bridge

DSH and Hermes are good at different halves of the same job. A DSH session has your repository, your diffs, and your attention. Hermes has skills, persistent memory, and the tools you configured on the machine where it runs.

Without a bridge, moving a task between the two means copying prompts and results by hand, or sharing a filesystem both sides can reach. This plugin makes the handoff a tool call: DSH delegates, Hermes works, the result comes back into the DSH transcript.

| Job | Where it belongs | What the bridge does |
| --- | --- | --- |
| Read the repo, propose a plan, edit a file, review a diff | DSH | The tools are ordinary DSH tools; their results land in the session |
| Run a long multi-step task, use skills, remember context | Hermes | `hermes_run` starts a fresh session; `hermes_chat` keeps a named one |
| Keep a conversation going across harness restarts | Hermes + bridge | Named sessions are persisted and restored with `session/load` |
| Use Hermes from a harness that has no DSH plugin | Any MCP host | The `hermes-acp-mcp` stdio server exposes the same six tools |

## Architecture

```
+--------------------------------+              +----------------------------------+
| DSH session (this machine)     |              | Hermes Agent (another machine)   |
|                                |              |                                  |
|  hermes_run / hermes_chat      |              |  hermes acp  (ACP server)        |
|  hermes_sessions / status      |              |    - skills                      |
|           |                    |              |    - memory                      |
|           v                    |              |    - MCP servers                 |
|  dsh-hermes-acp plugin         |              |    - model routing               |
|    index.js                    |              |                                  |
|    lib/config                  |              |                                  |
|    lib/tools                   |              |                                  |
|    lib/sessions                |              |                                  |
|           |                    |  ssh -T      |                                  |
|           v                    |  (or local   |                                  |
|    lib/transport ---------------->  spawn) ---|--> remote command                |
|           |                    |   stdio      |                                  |
|    lib/acp  <------------------+--------------+--  JSON-RPC 2.0, one object line |
+--------------------------------+              +----------------------------------+
```

The local side owns one `ssh` (or `hermes`) child process per live ACP session. The child's stdin/stdout are the ACP wire; its stderr is diagnostic output only. In local mode the `ssh` hop disappears and the plugin spawns `hermes` directly.

Inside the plugin:

| Path | Responsibility |
| --- | --- |
| `index.js` | DSH plugin entry: resolves config, registers the six tools, renders results |
| `lib/config.js` | Precedence between plugin row, environment, config file, defaults |
| `lib/transport.js` | Builds the local or `ssh` argv, validates it, probes `--version` |
| `lib/acp.js` | JSON-RPC client, session updates, permission requests, timeouts |
| `lib/sessions.js` | Named-session store, child reuse, idle reaping, `run`/`chat` |
| `lib/profiles.js` | Live roster read from Hermes's ROSTER.md, parsed and cached |
| `lib/tools.js` | Tool schemas and handlers, shared by the plugin and the MCP server |
| `lib/redact.js` | Secret-shaped text redaction for results and logs |
| `mcp/server.js` | MCP stdio server exposing the same six tools |

Details: [docs/DESIGN.md](docs/DESIGN.md) for boundaries and state, [docs/PROTOCOL.md](docs/PROTOCOL.md) for the wire, [docs/SECURITY.md](docs/SECURITY.md) for the trust model.

## Requirements

- Node.js 20 or newer on the machine that runs DSH.
- DSH with the Tools service (the plugin registers tools through it).
- Hermes with ACP support on the target machine: `hermes --version` works and the `acp` subcommand is available.
- For remote use: SSH key auth that works without a prompt in a non-interactive shell. The bridge always passes `BatchMode=yes`; it never asks for a password or a key passphrase.
- No runtime npm dependencies. The package uses Node built-ins only.

## Install

### As a DSH plugin, from GitHub

```sh
dsh plugin --profile desktop add github:aporb/dsh-hermes-acp
```

Replace `desktop` with your profile name. The bundle inserts one profile row, `dsh-hermes-acp` (see `cordis.patch.yml`); restart the profile afterwards, because a bundle row is a profile layer. If the profile runs pnpm 11 with supply-chain policies, it can refuse to build a git-hosted dependency until the key it prints is added under `allowBuilds` in the profile's `pnpm-workspace.yaml`; the tarball below avoids that.

### From the release tarball

```sh
curl -fL -o dsh-hermes-acp-0.1.0.tgz \
  https://github.com/aporb/dsh-hermes-acp/releases/download/v0.1.0/dsh-hermes-acp-0.1.0.tgz
dsh plugin --profile desktop add ./dsh-hermes-acp-0.1.0.tgz
```

The release URL can also be passed to `dsh plugin` directly. Both forms were verified on pnpm 10.

### From npm, once published

```sh
dsh plugin --profile desktop add dsh-hermes-acp
```

The package name is reserved on npm, but no version is published yet; use GitHub or the tarball until then.

### From a local checkout

```sh
git clone https://github.com/aporb/dsh-hermes-acp ~/src/dsh-hermes-acp
dsh plugin --profile desktop add ~/src/dsh-hermes-acp
```

Use the local path when you are changing the plugin. Every install path uses the same config file.

### As an MCP server, for a harness with no DSH plugin

```sh
node ~/src/dsh-hermes-acp/mcp/server.js
# or, from inside a checkout
node ./mcp/server.js
```

The server speaks MCP over stdio. The `hermes-acp-mcp` bin is published with the package; until then, point your MCP client at the script path. See [the MCP shim](#using-the-mcp-shim-from-another-harness).

## 60-second quickstart

### Hermes on this machine

```sh
# 1. Hermes is present
hermes --version

# 2. Copy the example config, then remove the "host" and "profile" keys
#    for local use (or delete the file to run on defaults)
mkdir -p ~/.dsh
cp hermes-acp.example.json ~/.dsh/hermes-acp.json
```

In a DSH session, ask for `hermes_status`; it reports `"transport": "local"` and the Hermes version. Then:

```json
{ "prompt": "Summarise the open TODOs in README.md and propose an order." }
```

That is `hermes_run`. For repeat work with one agent, call `hermes_profiles` once, then `hermes_agent` with the profile you chose; every later call continues that profile's single stored conversation. A named ad-hoc session also survives the next call:

```json
{ "session": "release-prep", "prompt": "Read the repo and list what blocks a release." }
```

### Hermes on another machine over SSH

```sh
# 1. Key auth works without a prompt, and the far side finds hermes
ssh -T -o BatchMode=yes YOUR-SSH-HOST 'hermes --version'

# 2. Point the config at that host
$EDITOR ~/.dsh/hermes-acp.json   # set "host" and, if you use one, "profile"
```

```json
{ "host": "YOUR-SSH-HOST", "profile": "YOUR-PROFILE" }
```

`hermes_status` should now report `"transport": "ssh YOUR-SSH-HOST"`. If it fails, the error carries the tail of the far side's stderr.

Full walkthrough, including troubleshooting: [docs/QUICKSTART.md](docs/QUICKSTART.md).

## Configuration

Precedence, highest first:

1. The plugin row's own `config` (a profile patch).
2. Environment variables.
3. `~/.dsh/hermes-acp.json`, `$DSH_HOME/hermes-acp.json`, or the file named by `$HERMES_ACP_CONFIG`.
4. Built-in defaults.

A local-only setup needs no config file at all. A remote setup needs only `host`.

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `host` | string | none | SSH destination. Omit to run `hermes` on this machine. |
| `profile` | string | none | Hermes profile: `hermes -p <profile> acp ...`. |
| `command` | string | `hermes` | Executable on the far side (or locally). |
| `acpArgs` | string[] | `["acp", "--accept-hooks"]` | Arguments passed after the optional `-p <profile>`. |
| `sshArgs` | string[] | `[]` | Extra arguments for `ssh`, inserted before the host. Each must pass the same allowlist. |
| `approval` | `ask` \| `edits` \| `none` | `edits` | Hermes's own edit approval policy. See below. |
| `timeoutMs` | number | `300000` | Per-turn deadline. Also caps a call's `timeout_s`. |
| `idleMs` | number | `600000` | Close an idle ACP child after this long. The session mapping is kept. |
| `maxChildren` | number | `4` | Live ACP children allowed; the oldest idle one is closed to make room. |
| `cwd` | string | none | Explicit working directory for `session/new`. Use an absolute path that exists on the agent's machine; the bridge does not expand `~`. |
| `remoteCwd` | string | `/tmp` | Working directory used when `host` is set and no `cwd` is given. It must already exist on the far side. |
| `stateDir` | string | `$DSH_HOME/state/dsh-hermes-acp` | Where `sessions.json` lives. |

Environment overrides: `HERMES_ACP_HOST`, `HERMES_ACP_PROFILE`, `HERMES_ACP_COMMAND`, `HERMES_ACP_APPROVAL`, `HERMES_ACP_TIMEOUT_S` (seconds).

Approval modes map to the Hermes `edit_approval_policy` config option:

| `approval` | Sent to Hermes | In practice |
| --- | --- | --- |
| `ask` | `ask` | Hermes asks before edits; the bridge answers the permission request with allow-once |
| `edits` | `workspace_session` | Workspace edits are approved for the session without asking |
| `none` | `session` | Hermes does not ask at all |

The bridge never shows you a permission dialog. `ask` means Hermes still reasons about approvals; it does not mean a human confirms each one. See [docs/SECURITY.md](docs/SECURITY.md).

The example file is [hermes-acp.example.json](hermes-acp.example.json). It is valid JSON on purpose: copy it, then edit or delete keys. It sets `host` to `YOUR-SSH-HOST` and `profile` to `YOUR-PROFILE`; remove both for local use.

## Tools

| Tool | Use it for | Arguments |
| --- | --- | --- |
| `hermes_profiles` | The live Hermes roster: each profile's job, what it owns, what it refuses. Read from Hermes's ROSTER.md, cached five minutes. | `refresh?` |
| `hermes_agent` | One named agent profile, in its single stored conversation that every DSH session reuses. | `profile`, `prompt`, `reset?`, `approval?`, `timeout_s?` |
| `hermes_run` | One self-contained task. Fresh ACP session, closed afterwards. | `prompt`, `profile?`, `cwd?`, `approval?`, `timeout_s?` |
| `hermes_chat` | Multi-turn work under a stable name. Context persists across calls and restarts. | `session`, `prompt`, `profile?`, `approval?`, `reset?`, `timeout_s?` |
| `hermes_sessions` | List the stored names, or delete one. | `action`: `list` \| `delete`, `session?` |
| `hermes_status` | Check transport, config source, approval, stored sessions, and the live Hermes version. | none required (`probe: false` skips the version check) |

Every tool returns one JSON object. Success is `{ "ok": true, ... }`; failure is `{ "ok": false, "error": { "code": "...", "message": "..." } }`. `timeout_s` is in seconds and cannot exceed the configured `timeoutMs`.

### hermes_run

```json
{
  "prompt": "Audit the repository at /home/you/src/project for TODO comments and rank them by risk.",
  "cwd": "/home/you/src/project",
  "approval": "edits",
  "timeout_s": 600
}
```

Returns the agent's final text, the tool calls it made, usage, stop reason, elapsed time, and the ACP session id. The session is closed; nothing is stored for a follow-up.

### hermes_chat

```json
{
  "session": "release-audit",
  "prompt": "Start a release audit. List the checks you plan to run before reading any file.",
  "timeout_s": 900
}
```

The next call continues the same context:

```json
{ "session": "release-audit", "prompt": "Proceed with check 1 and report findings." }
```

Set `"reset": true` to discard the stored session and start over under the same name. The first call decides `profile` and `cwd`; later calls reuse the stored values. A different profile or cwd takes effect only when the bridge has to open a new child.

### hermes_sessions

```json
{ "action": "list" }
```

Returns each name with its ACP session id, profile, host, cwd, `lastUsed`, and whether a live child currently backs it. To forget a conversation:

```json
{ "action": "delete", "session": "release-audit" }
```

Delete also closes the live child if one exists. It does not delete anything on the Hermes machine.

### hermes_status

```json
{}
```

Reports the resolved config path, transport (`local` or `ssh <host>`), profile, approval mode, timeout, the names of live children, the number of stored sessions, and the result of running `hermes --version` (or `hermes -p <profile> --version`) on the target. Use it before blaming a tool call for a connection problem.

## Using the MCP shim from another harness

`hermes-acp-mcp` is the same bridge behind a different door: MCP over stdio, with the same six tools, the same config file, the same env overrides, and the same state file. A named session started there is visible to the DSH plugin, and the reverse.

Most MCP hosts take a command and arguments. The exact wrapper key differs by host; point the host at the script:

```json
{
  "mcpServers": {
    "hermes": {
      "command": "node",
      "args": ["/absolute/path/to/dsh-hermes-acp/mcp/server.js"]
    }
  }
}
```

The `hermes-acp-mcp` bin is published with the package; until then, use the script path.

The server implements MCP `initialize`, `ping`, `tools/list`, and `tools/call`. Tool arguments are identical to the DSH tools above. Its stdout is protocol only; diagnostics go to stderr.

## Prior art and why this exists

| Project | Focus | How this project differs |
| --- | --- | --- |
| [guiyinrenshi/dsh-hermes-link](https://github.com/guiyinrenshi/dsh-hermes-link) | Links DSH and Hermes on the same host using a file-based protocol | `dsh-hermes-acp` speaks ACP over a process pipe, so the agent can live on another machine with no shared filesystem |
| [beimianism/Hermes-to-DSH](https://github.com/beimianism/Hermes-to-DSH) | Injects Hermes skills into DSH | This bridge runs Hermes as an agent and returns its work; skills stay Hermes's business |
| [xiaoyu7044/dsh-hermes-bridge](https://github.com/xiaoyu7044/dsh-hermes-bridge) | Unrelated npm package with a confusingly similar name | This repository is not that package. It is ACP-native and remote-first. |

ACP is the reason the remote case is simple: the protocol already carries sessions, streaming updates, and permission requests over plain stdio, so the transport is `ssh -T ... hermes acp` and nothing else. The prompt travels on stdin, never as part of a shell command.

## Limitations

- The target must speak ACP (`hermes acp`). The bridge targets protocol version 1.
- Context across restarts needs `session/load` support on the agent. If loading fails, the bridge starts a fresh session and logs the fallback; the earlier context is lost.
- Permission requests are answered automatically: first `allow_once`, then `allow_always`, otherwise cancelled. There is no human-in-the-loop approval in the bridge.
- Text prompts only. No image, audio, or embedded resource content blocks.
- A call returns when the turn ends. Progress updates are folded internally; they are not streamed into the DSH UI.
- The ACP client tracks one active turn per child. The bridge does not queue turns: do not start a second `hermes_chat` call on the same name while one is still running.
- Aborting a tool call rejects the local request but does not send `session/cancel`, so the Hermes turn can continue to completion on the far side.
- `host`, `profile`, `command`, `acpArgs`, and `sshArgs` must match `^[A-Za-z0-9._:@/+=-]+$`. Spaces, quotes, and shell metacharacters are rejected. Put complex SSH options in `~/.ssh/config` instead.
- SSH must be non-interactive: key auth, `BatchMode=yes`, and a populated `known_hosts`. There is no password fallback.
- `cwd` is passed through, not expanded. Use an absolute path.
- Redaction of secret-shaped text is best effort, not a guarantee.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/QUICKSTART.md](docs/QUICKSTART.md) | Copy-paste setup, local and over SSH, plus troubleshooting |
| [docs/DESIGN.md](docs/DESIGN.md) | Stage-gated workflow, component boundaries, session state machine, failure modes |
| [docs/PROTOCOL.md](docs/PROTOCOL.md) | Wire methods, request/response shapes, the `session/update` fold |
| [docs/SECURITY.md](docs/SECURITY.md) | Trust model, argv validation, approval modes, redaction, reporting |
| [docs/DETAIL.md](docs/DETAIL.md) | Short reference card for the plugin |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development setup, gates, commit conventions |
| [CHANGELOG.md](CHANGELOG.md) | Release history |

## License

MIT. See [LICENSE](LICENSE).
