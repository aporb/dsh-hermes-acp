# Protocol

The wire between the bridge and the Hermes Agent. This is the Agent Client Protocol (ACP) as this bridge uses it: JSON-RPC 2.0 over newline-delimited JSON. The same document is what a contributor needs to change `lib/acp.js`, and what a debugger needs to read a transcript.

## Framing and transport

- One JSON object per line, UTF-8, terminated by `\n`. The bridge writes exactly one line per message and splits incoming data on `\n`.
- stdout of the child is the protocol. Any non-JSON line is ignored and logged; it is never treated as a result.
- stderr of the child is diagnostic only. The last 40 chunks are kept and the last 1200 characters are attached to a failure message.
- JSON-RPC ids are integers starting at 1, unique per child process. Requests are matched by `id`; messages without an `id` are notifications.
- The bridge sends requests and answers server-to-client requests. It never sends a response to a notification.

The child command is one of:

```sh
# local
hermes [-p PROFILE] acp --accept-hooks

# remote
ssh -T -o BatchMode=yes -o ConnectTimeout=10 \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=4 \
    [sshArgs...] HOST hermes [-p PROFILE] acp --accept-hooks
```

Every argv element in that command is validated against `^[A-Za-z0-9._:@/+=-]+$` before it is used. The prompt is never part of it; it travels inside `session/prompt` on stdin.

## Methods

| Method | Direction | Purpose |
| --- | --- | --- |
| `initialize` | client → agent | Version and capability handshake |
| `session/new` | client → agent | Create an ACP session |
| `session/load` | client → agent | Resume an ACP session by id |
| `session/set_config_option` | client → agent | Set `edit_approval_policy` (best effort) |
| `session/prompt` | client → agent | Run one turn |
| `session/cancel` | client → agent | Ask the agent to stop the current turn |
| `session/update` | agent → client | Streaming update during a turn |
| `session/request_permission` | agent → client | Ask the client to approve an action |

The bridge advertises `terminal: false` and `fs.readTextFile: false`, `fs.writeTextFile: false`. An agent must not call terminal or filesystem client methods. Any other client method it does call gets `-32601`.

## initialize

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"terminal":false,"fs":{"readTextFile":false,"writeTextFile":false}},"clientInfo":{"name":"dsh-hermes-acp","version":"0.1.0"}}}
```

The response is used only for capabilities; its fields are abridged here:

```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true},"authMethods":[],"agentInfo":{"name":"hermes","version":"..."}}}
```

The client sends `protocolVersion: 1` and does not compare the number the agent returns. A mismatch shows up later as a failed method, not at the handshake.

Deadline: the smaller of `timeoutMs` and 30 s.

## session/new

```json
{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/home/you/src/project","mcpServers":[]}}
```

```json
{"jsonrpc":"2.0","id":2,"result":{"sessionId":"ses_01H...","configOptions":[{"id":"edit_approval_policy","name":"Edit approval policy","currentValue":"workspace_session","options":[{"value":"ask","name":"Ask"},{"value":"workspace_session","name":"Workspace session"},{"value":"session","name":"Session"}]}]}}
```

The bridge requires a non-empty string `sessionId` and rejects the response otherwise (`PROTOCOL`). `configOptions` is optional and is not validated.

Deadline: the smaller of `timeoutMs` and 60 s.

## session/load

```json
{"jsonrpc":"2.0","id":3,"method":"session/load","params":{"sessionId":"ses_01H...","cwd":"/home/you/src/project","mcpServers":[]}}
```

```json
{"jsonrpc":"2.0","id":3,"result":{"configOptions":[]}}
```

A null or absent result is accepted. The bridge uses the stored `sessionId` it sent, not one from the response. If the request errors, the bridge logs the failure and creates a new session with `session/new`; that fallback is the only place a saved conversation silently gets a new id.

Deadline: the smaller of `timeoutMs` and 60 s.

## session/set_config_option

```json
{"jsonrpc":"2.0","id":4,"method":"session/set_config_option","params":{"sessionId":"ses_01H...","configId":"edit_approval_policy","value":"workspace_session"}}
```

The bridge sends this before every prompt when an approval mode is in effect. Any error, including an agent that does not know the method, is logged and ignored; the turn still runs with the agent's own default. This is why `approval` is advisory, not a guarantee. Deadline: 20 s, no retry.

Approval value mapping:

| Bridge `approval` | `value` sent |
| --- | --- |
| `ask` | `ask` |
| `edits` | `workspace_session` |
| `none` | `session` |

## session/prompt

```json
{"jsonrpc":"2.0","id":5,"method":"session/prompt","params":{"sessionId":"ses_01H...","prompt":[{"type":"text","text":"List the TODOs in README.md."}]}}
```

Between the request and its response the agent sends `session/update` notifications. The response arrives when the turn ends:

```json
{"jsonrpc":"2.0","id":5,"result":{"stopReason":"end_turn","usage":{"inputTokens":421,"outputTokens":88}}}
```

`stopReason` is passed through unchanged; the bridge defaults it to `end_turn` when absent. ACP stop reasons include `end_turn`, `max_tokens`, `max_turn_requests`, `refusal`, and `cancelled`.

Deadline: the call's `timeout_s` (converted to ms, capped at `timeoutMs`), else `timeoutMs`. On timeout the request rejects; the bridge does not wait for the agent and does not send `session/cancel` in that path.

## session/cancel

```json
{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"ses_01H..."}}
```

A notification, no response expected. `AcpClient.cancel()` can send it, but the tool layer does not currently call it when a DSH tool call is aborted, so an aborted call can leave the Hermes turn running. Treat this method as available, not as wired into every abort path.

## session/update fold

Each notification has the shape `{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"...","update":{...}}}`. The `update.sessionUpdate` value selects the fold:

| `sessionUpdate` | Fields read | Fold into the turn result |
| --- | --- | --- |
| `agent_message_chunk` | `content: {type:"text", text}` | Appended to `text`; forwarded to the live update callback |
| `agent_thought_chunk` | `content: {type:"text", text}` | Appended to `thinking` |
| `tool_call` | `toolCallId`, `title`, `kind`, `status` | Inserted into the tool map keyed by `toolCallId` |
| `tool_call_update` | `toolCallId`, `title?`, `status?` | Merged into the existing entry; later fields win |
| `plan` | `entries` | Replaces `plan`, first 50 entries kept |
| `usage_update` | `used`, `size` | `usage = {used, size}` |
| `session_info_update` | `title` | `title` is kept |
| anything else | — | Ignored |

The prompt result returned to the caller is:

```json
{
  "text": "trimmed concatenation of agent_message_chunk",
  "thinking": "trimmed concatenation of agent_thought_chunk",
  "stopReason": "end_turn",
  "usage": {"inputTokens":421,"outputTokens":88},
  "tools": [{"id":"call_1","title":"Read file","kind":"read","status":"completed"}],
  "plan": null,
  "title": null
}
```

`tools` keeps at most 50 entries. `usage` prefers the prompt response's `usage` and falls back to the last `usage_update`. The session layer adds `sessionId`, `session`, `profile`, `transport`, and `elapsedMs` where they apply, and `invokeTool` wraps everything as `{ok:true,...}`.

## session/request_permission

The agent asks the client to approve an action. The bridge answers immediately; it never queues the request for a human.

```json
{"jsonrpc":"2.0","id":7,"method":"session/request_permission","params":{"sessionId":"ses_01H...","toolCall":{"toolCallId":"call_1","title":"Write file"},"options":[{"optionId":"allow-once","name":"Allow once","kind":"allow_once"},{"optionId":"allow-always","name":"Always allow","kind":"allow_always"},{"optionId":"reject-once","name":"Reject","kind":"reject_once"}]}}
```

Selection order:

1. First option whose `kind` is `allow_once`.
2. Else first option whose `kind` is `allow_always`.
3. Else first option whose `optionId` matches `/allow/i`.
4. Else cancelled.

Response for a selection:

```json
{"jsonrpc":"2.0","id":7,"result":{"outcome":{"outcome":"selected","optionId":"allow-once"}}}
```

Response when nothing is allowed:

```json
{"jsonrpc":"2.0","id":7,"result":{"outcome":{"outcome":"cancelled"}}}
```

## Unknown client methods

Any server-to-client request other than `session/request_permission` is answered with a JSON-RPC error, so the agent is never left waiting:

```json
{"jsonrpc":"2.0","id":9,"error":{"code":-32601,"message":"unsupported client method: fs/read_text_file"}}
```

## Errors and deadlines

An agent error response becomes an `AcpError` carrying the JSON-RPC `code` (as a string), its `message`, and its `data`. The bridge's own codes:

| Code | Meaning |
| --- | --- |
| `SPAWN_FAILED` | The child could not start (missing binary, `ssh` failure at exec) |
| `EXIT` | The child exited while requests were pending |
| `CLOSED` | A request was attempted on a dead child, or stdin is closed |
| `TIMEOUT` | No response within the method deadline |
| `ABORTED` | The caller's abort signal fired |
| `PROTOCOL` | A response was structurally unusable (for example `session/new` without `sessionId`) |
| `WRITE_FAILED` | Writing to the child's stdin failed |

On failure, `invokeTool` returns `{"ok":false,"error":{"code":"...","message":"..."}}`; the message is truncated to 2000 characters and may include the far side's stderr tail.

| Request | Deadline |
| --- | --- |
| `initialize` | min(`timeoutMs`, 30 s) |
| `session/new` | min(`timeoutMs`, 60 s) |
| `session/load` | min(`timeoutMs`, 60 s) |
| `session/set_config_option` | min(`timeoutMs`, 20 s) |
| `session/prompt` | call `timeout_s` (capped at `timeoutMs`), else `timeoutMs` |
| `hermes --version` probe | 10 s, or 6 s connect / 10 s total through SSH |

## Transcript: one fresh run

Request lines out, notification lines in, result lines in. Omitted lines are marked `...`.

```
C-> {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,...}}
S-> {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}}
C-> {"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/home/you/src/project","mcpServers":[]}}
S-> {"jsonrpc":"2.0","id":2,"result":{"sessionId":"ses_01H...","configOptions":[...]}}
C-> {"jsonrpc":"2.0","id":3,"method":"session/set_config_option","params":{"sessionId":"ses_01H...","configId":"edit_approval_policy","value":"workspace_session"}}
S-> {"jsonrpc":"2.0","id":3,"result":{}}
C-> {"jsonrpc":"2.0","id":4,"method":"session/prompt","params":{"sessionId":"ses_01H...","prompt":[{"type":"text","text":"List the TODOs in README.md."}]}}
S-> {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_01H...","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Reading README.md."}}}}
S-> {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_01H...","update":{"sessionUpdate":"tool_call","toolCallId":"call_1","title":"Read file","kind":"read","status":"in_progress"}}}
S-> {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_01H...","update":{"sessionUpdate":"tool_call_update","toolCallId":"call_1","status":"completed"}}}
S-> {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"ses_01H...","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"1. ..."}}}}
S-> {"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}
```

Mapping to the DSH tool result: `text` is the two message chunks joined, `tools` contains one entry in `completed` state, `stopReason` is `end_turn`, plus the bridge's `ok`, `sessionId`, `transport`, and `elapsedMs`.

## Where state lives outside the wire

The protocol knows nothing about session names. The bridge keeps `name -> acpSessionId` in `$DSH_HOME/state/dsh-hermes-acp/sessions.json` (mode `0600`), so a name survives a restart only if the agent can `session/load` that id. A new session is created when `reset` is set, when no id is stored, or when loading fails. Nothing in the state file is sent to the agent except the `sessionId` argument of `session/load` and `session/prompt`.
