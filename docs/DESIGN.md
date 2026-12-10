# Design

How the bridge is put together, how it changes, and what it deliberately does not do.

## Scope and non-goals

In scope:

- Run a Hermes Agent over ACP from a DSH session, locally or across SSH.
- Expose one-shot tasks, named persistent sessions, session management, and a status probe as six DSH tools.
- Serve the same six tools over MCP stdio for harnesses that have no DSH plugin.
- Keep machine-specific facts (hosts, profiles, paths, tokens) out of the public repository.

Not in scope:

- Running Hermes' internal skills, memory, or model routing. Hermes owns those.
- A shared filesystem, a daemon, an HTTP endpoint, or a queue between the two machines.
- A human approval UI for Hermes' tool calls. The bridge answers ACP permission requests automatically.
- Multiplexing one ACP child across concurrent prompts. One child runs one prompt at a time.

## Stage-gated workflow

Work moves through five stages. A stage does not start until the previous gate passes. The point is to keep protocol changes, security-relevant changes, and public-data changes from reaching `main` without the matching check.

| Stage | Question | Artifacts | Gate to leave the stage |
| --- | --- | --- | --- |
| 1. Research | What does ACP actually say, and what does `hermes acp` actually do? | Notes in the PR or issue; a transcript of a manual `initialize` / `session/new` / `session/prompt` exchange | Method names, parameter shapes, and failure modes are confirmed against a real agent, not guessed |
| 2. Design | Where does the change live, and what breaks if it is wrong? | A short design note in the PR: boundaries touched, state changes, failure handling, public-data impact | Another maintainer agrees the boundary is right; the security and public-data impact is stated |
| 3. Build | Is the change small and testable? | Code plus tests under `test/`; docs updated in the same PR | `npm test` passes; no new runtime dependency; no private data added |
| 4. Verify | Does it work against a real bridge, not only mocks? | Test run output; a manual local run; a manual SSH run when transport changed | `npm test` and `npm run gate` pass; protocol changes verified against a live `hermes acp`; new failure paths exercised |
| 5. Release | Is the public artifact safe and described? | CHANGELOG entry, version bump, tag | Public-data scan is clean; README/docs match the code; gates pass on the release commit |

Rules that hold across every stage:

- A protocol change updates [PROTOCOL.md](PROTOCOL.md) in the same commit as the code.
- A security-relevant change updates [SECURITY.md](SECURITY.md) in the same commit as the code.
- A change to install, config, or defaults updates README and QUICKSTART in the same PR.
- A change to the public/private boundary (below) is reviewed by the maintainer before merge, not after.

## Component boundaries

| Component | Owns | Must not |
| --- | --- | --- |
| `index.js` | Plugin entry, tool registration, result rendering, shutdown hook | Parse the protocol, build argv, or read the session store directly |
| `lib/config.js` | Precedence and normalization of all config keys | Spawn processes or know about ACP |
| `lib/transport.js` | Spawn spec (local or `ssh`), argv validation, `--version` probe | Send ACP methods or keep state |
| `lib/acp.js` | JSON-RPC framing, request/response correlation, `session/update` fold, permission answers, deadlines | Read config files, name sessions, or decide policy |
| `lib/sessions.js` | Named-session store, child pool, reuse/restore, idle reaping, `run`/`chat`/`agent`/`sessions`/`status` | Talk JSON-RPC directly or validate argv |
| `lib/profiles.js` | Roster read, parse, and cache | Spawn processes or keep sessions |
| `lib/tools.js` | Tool schemas and handlers shared by both surfaces | Own transport or storage |
| `lib/redact.js` | Secret-shaped text redaction | Decide trust or permissions |
| `mcp/server.js` | MCP stdio framing and method dispatch over the same tool handlers | Reimplement tool semantics |
| `cordis.patch.yml` | Bundle row insertion (`dsh-hermes-acp`) | Carry machine-specific config |

Dependency direction is one way: `index.js` and `mcp/server.js` depend on `lib/`, and `lib/sessions.js` depends on `lib/acp.js`, `lib/transport.js`, and the store. `lib/acp.js` and `lib/transport.js` do not import each other. Nothing under `lib/` imports a DSH package, so the library loads in any profile and the MCP server can use it unchanged.

One deliberate duplication: `index.js` and `mcp/server.js` both build a bridge. That is the seam. Tool metadata lives in `lib/tools.js` so the two surfaces cannot drift.

## Session and reuse state machine

State lives in two places: an in-memory map of live children (`name -> AcpClient`) and a JSON file on disk (`name -> { acpSessionId, profile, host, cwd, lastUsed }`). The file survives restarts; the children do not.

```
                    hermes_chat(name)
                           |
                           v
                 +-------------------+
                 | live child?       |
                 +-------------------+
                    |           |
                   yes          no
                    |           |
                    v           v
              +----------+  +-------------------+
              |  reuse   |  | spawn child       |
              +----------+  | initialize        |
                    |       | session/load?     |
                    |       +-------------------+
                    |          |           |
                    |        ok|           |unsupported/error
                    |          v           v
                    |     +---------+  +----------+
                    |     | restored|  |session/new|
                    |     +---------+  +----------+
                    |          |           |
                    +----------+-----------+
                               |
                               v
                        +--------------+
                        | set approval |
                        | prompt       |
                        +--------------+
                               |
                     +---------+---------+
                     |                   |
                   turn                error
                     |                   |
                     v                   v
              +-------------+     +---------------+
              | persist     |     | return error  |
              | lastUsed    |     | keep mapping  |
              +-------------+     +---------------+
                     |
          idle > idleMs or process exited
                     |
                     v
              +-----------------+
              | close child     |
              | keep mapping    |
              +-----------------+
```

Transitions in order for a `hermes_chat` call:

1. Normalize `session`. Reject an empty name.
2. If `reset` is true and a live child exists, close it and forget it.
3. If a live, unexited child exists for the name, reuse it.
4. Otherwise open one: respect `maxChildren` by closing the least-recently-used child, spawn, `initialize`, then `session/load` when a stored `acpSessionId` exists and `reset` is false. A load failure is logged and falls through to `session/new`.
5. Apply the approval mode with `session/set_config_option` (best effort; older agents may not advertise it).
6. Send `session/prompt` with the call's deadline and abort signal; fold updates into one result.
7. On success, update `lastUsed` in memory and on disk.
8. On error, return the error with the far side's stderr tail; keep the name mapping so a retry can try `session/load`.
9. The reaper runs every 30 s and closes children that exited or have been idle longer than `idleMs`. Closing a child does not remove the mapping.

`hermes_run` does not touch the name store. It spawns, initializes, creates a fresh session, prompts, and closes. Its result includes the ACP session id for diagnostics only; nothing is kept.

`hermes_sessions delete` closes a live child if present, then removes the mapping. It never contacts the Hermes machine, so it cannot delete agent-side history; it only forgets how to resume it.

`hermes_status` reads resolved config plus the store, and optionally runs `hermes [--version]` locally or through `ssh`. It never opens an ACP session.

Invariants:

- The client has one current-turn slot per child. Concurrent prompts on one name are not queued; callers must not overlap turns on a session.
- A persisted `acpSessionId` is only reused after a successful `session/load`; a failed load never silently points the name at a different session.
- The store is written atomically (temporary file, then rename) with mode `0600`.
- A corrupt store is not fatal: it loads as empty and is rewritten on the next successful call.

## Failure modes

| Failure | Detected by | Behavior | Operator action |
| --- | --- | --- | --- |
| SSH host unreachable | `ssh` exits non-zero (255 typical) or spawn error | Tool returns `ok: false` with the exit reason; a live mapping is kept | Check the network and `ssh -T -o BatchMode=yes HOST true` |
| SSH auth failure | stderr `Permission denied (publickey)` | Same; error message includes the stderr tail | `ssh-add -l`; fix `authorized_keys` |
| Unknown host key | `Host key verification failed` | Same; `BatchMode=yes` turns the prompt into an error | Add and verify the host key first |
| ACP version mismatch | `initialize` error, or unknown method returning `-32601` | `initialize` failure aborts the call; an unsupported `set_config_option` is logged and skipped | Upgrade Hermes, or pin `acpArgs` to a compatible subcommand |
| Agent never advertises `session/load` | Load request errors or no `sessionId` handling | Logged; falls back to `session/new`; the turn proceeds without prior context | Expected; use `hermes_chat` within one process lifetime, or accept the reset |
| Agent's permission request | `session/request_permission` from the agent | Answered `allow_once`; else `allow_always`; else `cancelled`; never blocks | Use `approval: "none"` to stop Hermes asking, or `ask` to keep it reasoning about approvals |
| Turn exceeds deadline | Per-request timer (`timeoutMs`, or the call's `timeout_s`) | Request rejects with a timeout error; the far side's turn may continue | Raise `timeoutMs`; check the agent's own logs |
| DSH tool call aborted | Abort signal on the tool execution | Local request rejects as aborted; no `session/cancel` is sent | Wait for the far side to finish, or restart the child with a new name |
| Child exits mid-turn | `exit` event | Pending requests reject; mapping is kept; next call respawns and loads | Retry; if it repeats, run `hermes acp` by hand on the target |
| More children than `maxChildren` | Child-pool check before spawn | Closes the least-recently-used child, then spawns | Raise `maxChildren` if many named chats must stay live |
| Two turns on one session name | Not detected | Not queued; the second prompt overwrites the client's current-turn slot | Call `hermes_chat` sequentially for a given name |
| Malformed line on stdout | JSON parse failure | Line is ignored and logged; the turn usually times out | Inspect the far side's stdout noise; it must be JSON-RPC only |
| Unreadable config | JSON parse error at load | Plugin fails loudly with the file path and parse error | Fix the JSON; validate it with `node -e` |
| Corrupt session store | Parse failure | Starts empty and rewrites on next success | Nothing; names are lost, agent history is not |

## Public/private split

The public repository is generic by construction. It contains code, tests, and documentation, plus one example config. It contains no real host name, address, profile name, username path, token, or key.

A separate private companion repository holds the real deployment facts:

- The real `hermes-acp.json` (host, profile, cwd).
- The profile patch that installs this plugin and sets its row config.
- Notes about the actual machines.

The dependency direction is strict:

```
private companion repo  --- depends on / pins --->  public dsh-hermes-acp
        |                                                  |
        | holds real hosts, profiles, tokens               | must never reference the companion
        v                                                  v
   not published                                      published, generic
```

Rules:

1. The public repo never names, links to, or imports the private repo. Not in README, not in tests, not in CI config.
2. The private repo pins the public repo at a tag or commit, so the public project can move without breaking a deployment.
3. Machine-specific config is never committed to the public repo. `.gitignore` excludes `hermes-acp.json`, `hermes-acp.local.json`, and `.env`; the public repo ships only `hermes-acp.example.json`.
4. The example config and every doc use placeholders: `YOUR-SSH-HOST`, `hermes-box`, `workstation`, `/home/you/...`. `~` is acceptable; a real home path is not.
5. Tests and fixtures use placeholder hosts and inspect validation, not real infrastructure. A live test must be opt-in and must read its target from the environment, never from a committed file.
6. Secret-shaped text is redacted before it reaches a tool result or a log line, but redaction is a last line of defence. The primary rule is that the bridge never carries credentials.
7. The public-data scan runs before release (see [CONTRIBUTING.md](../CONTRIBUTING.md)). It looks for tailnet/CGNAT addresses, private host names, personal profile names, tokens, and absolute home paths containing a real username.

Why this split: the bridge is useful to other people only if the repository is safe to read and to fork. The deployment is useful to its owner only if the real facts are versioned somewhere. One repository cannot be both, so they are separated, and the public one stays a dependency of the private one rather than the other way round.
