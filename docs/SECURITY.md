# Security

What the bridge trusts, what it can and cannot do, and how to report a problem.

## Trust model

| Party | Trusted for | Not trusted for |
| --- | --- | --- |
| The person running DSH | Their own config file, profile patch, and prompts | — |
| The DSH session | Deciding which tools to call and what to delegate | Seeing secrets the far side holds |
| The local machine | Holding the config and SSH keys | — |
| The remote host | Running `hermes` and whatever Hermes is configured to do | The local machine's files; the SSH key is only used to reach that host |
| The Hermes agent | Its own skills, tools, and approvals | The bridge's argv, the bridge's state, or the DSH transcript |

The trust boundary is the process edge. Everything before it is local configuration and code; everything after it is the remote agent's own security domain. The bridge is a transport and a small state store, not a sandbox and not an approval UI.

Consequences:

- Configuring `host`, `command`, or `acpArgs` is equivalent to saying "run this executable on that machine". Treat the config file as executable input, because it is.
- Hermes' own permissions are the only thing limiting what the agent does on the remote machine. The bridge's `approval` setting adjusts Hermes' edit policy; it does not add a gate.
- A prompt can contain anything you type. It is not a place for credentials, and the bridge does not scan prompts for secrets.

## Threat model

| Threat | Mitigation | Residual risk |
| --- | --- | --- |
| Shell injection through config (host, profile, command, args) | No shell is ever invoked. Every argv element must match `^[A-Za-z0-9._:@/+=-]+$`; spaces, quotes, `;`, `$`, backticks, `&`, `|`, newlines, and glob characters are rejected | `host` and `sshArgs` are validated for shell syntax, not for SSH's own option grammar. A value beginning with `-` can still be read as an `ssh` option, and `sshArgs` can change how `ssh` behaves. Only edit the config yourself |
| Prompt used as a command-line argument | The prompt travels only inside `session/prompt` on the child's stdin | An agent that logs its own input may store the prompt on the far side |
| Secret leaked into a tool result | `lib/redact.js` rewrites common secret shapes before a result is rendered or logged | Best effort. Unusual formats, split secrets, or secrets inside prose are not detected |
| Secret leaked into a log line | The bridge logs method failures, fallback decisions, and non-JSON lines, not prompt text or whole results | Agent stderr is captured and can contain anything the agent printed |
| Local state file read by another user | `sessions.json` is written with mode `0600`, atomically | The directory permissions follow `$DSH_HOME`; check them |
| Config file read by another user | The bridge only reads it; it never writes it | The file is yours to protect; `chmod 600` is sensible if it names internal hosts |
| An MCP client starts the shim | The MCP server has no authentication; it inherits the config and environment of whoever launches it | Any local process that can run `node mcp/server.js` can use the bridge. Keep MCP stdio local; do not expose it over a network socket |
| A remote host impersonates the intended one | SSH host key verification | Depends on a correct `known_hosts`; do not disable `StrictHostKeyChecking` |
| A compromised dependency | The package has no runtime npm dependencies and uses Node built-ins only; there is no npm publication yet | Once it is published, an unpinned install resolves whatever the registry serves; pin a version |

## Argument validation and the no-shell rule

The bridge builds an argument vector and passes it to `spawn` or `execFile`. It never passes a string to a shell. This is the primary injection defence.

Validated fields:

| Field | Where it goes | Validated |
| --- | --- | --- |
| `command` | executable name (local or after `ssh`) | yes |
| `profile` | `-p <profile>` | yes, when set |
| `acpArgs` | each element after `acp` | yes |
| `sshArgs` | each element before the host | yes |
| `host` | SSH destination | yes |

The allowlist is `^[A-Za-z0-9._:@/+=-]+$`. It deliberately admits characters common in host names, user names, absolute paths, and `key=value` SSH options, and deliberately excludes everything a shell treats specially: whitespace, quotes, `$`, backticks, `\`, `;`, `&`, `|`, `<`, `>`, `(`, `)`, `*`, `?`, `[`, `]`, `{`, `}`, `!`, `#`, `~`, and `%`. An invalid value fails before any process starts, with a message naming the field.

SSH is always run with `-T` (no TTY), `-o BatchMode=yes` (no password or passphrase prompts), `-o ConnectTimeout=10`, and keepalive options. A host that needs an interactive prompt cannot be reached by design.

## What the bridge can and cannot do

| The bridge can | The bridge cannot |
| --- | --- |
| Start `hermes` locally or through `ssh` | Read or write files on the remote host itself; the agent does that |
| Send text prompts and receive results, updates, and tool-call summaries | Install, configure, or upgrade Hermes |
| Store a name-to-session-id mapping on the local machine | Store or manage credentials, tokens, or SSH keys |
| Answer Hermes' permission requests automatically | Pause a turn and wait for a human to approve |
| Report a tool failure with the far side's stderr tail | Guarantee that the agent's actions are safe or reversible |
| Redact secret-shaped text in results and logs | Guarantee that no secret ever appears in a result |
| Run several ACP children up to `maxChildren` | Run two prompts concurrently on one child |

## Approval modes

Hermes exposes an `edit_approval_policy` config option. The bridge sets it with `session/set_config_option` before prompts, best effort.

| `approval` | Hermes policy | What actually happens |
| --- | --- | --- |
| `ask` | `ask` | Hermes still asks. The bridge answers the permission request: first `allow_once`, else `allow_always`, else cancelled |
| `edits` | `workspace_session` | Workspace edits are approved for the session; no request reaches the bridge |
| `none` | `session` | Hermes does not ask at all |

The important part: the bridge never shows the human a permission prompt and never blocks on one. `ask` is not a human-in-the-loop mode; it is "Hermes reasons about approvals and the bridge says yes to the first allow-once option". If a turn needs a human decision, this bridge is the wrong layer for it.

If the agent does not advertise the config option, the call to set it fails, is logged, and the turn runs with the agent's default. `approval` is therefore advisory.

## Redaction

Applied to every tool result and to any value the bridge renders, before it reaches the DSH model or the MCP client. `lib/redact.js` replaces:

- `sk-...` API-key shapes.
- GitHub token prefixes (`gho_`, `ghp_`, `ghu_`, `ghs_`, `github_pat_`).
- Slack token prefixes (`xoxa-`, `xoxb-`, `xoxp-`, `xoxr-`, `xoxs-`).
- `Bearer <token>`.
- JWT-shaped strings (`eyJ...`).
- PEM `BEGIN ... PRIVATE KEY` blocks.
- `password=`, `passwd:`, `token=`, `secret=`, `api_key=` values in text.

Limits: this is pattern matching on the string form of the result. A secret in an unexpected shape, split across chunks, encoded, or described in prose passes through. The bridge never receives credentials by design, so redaction is the second line of defence, not the first. The first is: keep secrets out of prompts and out of the Hermes machine's transcript.

## Data at rest and in transit

- Config: `~/.dsh/hermes-acp.json` (or `$DSH_HOME/hermes-acp.json`, or `$HERMES_ACP_CONFIG`). Holds host, profile, command, policy values. No tokens. Commit only the example file, with placeholders.
- State: `$DSH_HOME/state/dsh-hermes-acp/sessions.json`, mode `0600`, atomic write. Holds names, ACP session ids, profile, host, cwd, `lastUsed`. Losing it loses names, not agent history.
- Transit: SSH handles transport encryption and host authentication. The bridge never reads or copies private keys; it relies on the user's SSH agent and config. Local mode is a pipe between two processes on the same machine, with no network exposure.
- No listening ports, no HTTP client, no telemetry, and no phone-home. The bridge's only outbound process is the `ssh` or `hermes` child it spawns.

## Supply chain

- No runtime npm dependencies (`dependencies` is empty); Node built-ins only.
- Node 20 or newer is required.
- Installing as a DSH plugin pulls this repository at the ref you name. There is no npm publication yet; when there is, an unpinned install resolves whatever the registry serves. For a deployment that must not move, pin a commit or a tag in the private companion repo rather than tracking a branch.

## Reporting a vulnerability

Do not open a public issue for a security problem, and do not paste a real host name, a tailnet address, a profile name, a token, or a transcript that contains any of them.

1. Use GitHub's private vulnerability reporting for the repository (`Security` tab, "Report a vulnerability"). If that is unavailable, contact the maintainer listed in `package.json` through the GitHub profile.
2. Include: the version or commit, the transport in use, the smallest config that reproduces it, and the kind of impact. Replace every real host and token with a placeholder.
3. If you suspect a key or token leaked, rotate it first. The maintainer cannot revoke a credential that was never in the repository.

Expect an acknowledgement within a few days. Fixes for transport or argv-validation issues are released as a patch version with a CHANGELOG entry; the report stays private until a fix is available.

## Hardening checklist

- [ ] SSH uses key auth, and `known_hosts` was populated and verified.
- [ ] `~/.dsh/hermes-acp.json` is mode `0600` if it names internal hosts.
- [ ] `$DSH_HOME/state/dsh-hermes-acp/sessions.json` is mode `0600`.
- [ ] The remote `hermes` profile is the one you intend, with the tools and permissions you intend.
- [ ] `approval` is `none` or `edits` unless you specifically want Hermes to keep reasoning about approvals.
- [ ] Prompts contain no credentials and no private keys.
- [ ] The MCP shim, if used, is launched only by clients on the same machine.
- [ ] The public repository is clean of real hosts, addresses, profiles, and tokens before every push.
