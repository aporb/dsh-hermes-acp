# Quickstart

A working bridge in a few minutes, either locally or across SSH. Every command uses placeholders: replace `YOUR-SSH-HOST`, `hermes-box`, `workstation`, and `/home/you/...` with your own values.

- `YOUR-SSH-HOST` — the SSH destination, as written in `~/.ssh/config` or as `user@host`.
- `hermes-box` — a placeholder host name used in examples that do not need SSH.
- `/home/you` — your home directory on the machine where DSH runs.

## Before you start

| Check | Command | Expected |
| --- | --- | --- |
| Node is new enough | `node --version` | `v20.x` or newer |
| Hermes is installed locally | `hermes --version` | a version string |
| Hermes is installed remotely | `ssh -T -o BatchMode=yes YOUR-SSH-HOST 'hermes --version'` | a version string, no prompt |
| SSH key auth works | `ssh -T -o BatchMode=yes YOUR-SSH-HOST true && echo ok` | `ok` |
| Hermes speaks ACP | `hermes_status` in a DSH session, after install | `hermes.ok` is true |

If the SSH checks prompt for anything, fix that first. The bridge sets `BatchMode=yes`, so a prompt becomes a failure, not a dialog. The install commands assume your DSH version has `dsh plugin add`; if it does not, add the bundle through your profile patch instead.

## Install

```sh
dsh plugin --profile desktop add github:aporb/dsh-hermes-acp
```

Replace `desktop` with your profile. Restart the profile afterwards. If that profile runs pnpm 11 with supply-chain policies, allowlist the key it prints under `allowBuilds`, or install the release tarball instead:

```sh
curl -fL -o dsh-hermes-acp-0.1.0.tgz \
  https://github.com/aporb/dsh-hermes-acp/releases/download/v0.1.0/dsh-hermes-acp-0.1.0.tgz
dsh plugin --profile desktop add ./dsh-hermes-acp-0.1.0.tgz
```

From a checkout instead:

```sh
git clone https://github.com/aporb/dsh-hermes-acp ~/src/dsh-hermes-acp
dsh plugin --profile desktop add ~/src/dsh-hermes-acp
```

The bundle inserts one profile row, `dsh-hermes-acp`. Its own `config` block, if you add one, overrides both the environment and the config file.

## Local Hermes

1. Copy the example config and keep only what you need:

   ```sh
   mkdir -p ~/.dsh
   cp hermes-acp.example.json ~/.dsh/hermes-acp.json
   ```

2. Edit `~/.dsh/hermes-acp.json`: delete the `host` and `profile` keys, keep `"approval": "edits"` unless you want something else. A file is optional for local use; deleting it also works and uses the defaults.

3. In a DSH session, call `hermes_status`. You should see:

   ```json
   { "ok": true, "transport": "local", "approval": "edits", "hermes": { "ok": true, "version": "..." } }
   ```

4. Run one task:

   ```json
   { "prompt": "List the files in /home/you/src/project and say what kind of project it is." }
   ```

   This is `hermes_run`. The ACP session is closed when the turn ends.

5. Start a conversation that survives the next call:

   ```json
   { "session": "workspace", "prompt": "Read /home/you/src/project/README.md and summarise it." }
   ```

   Follow up with `{ "session": "workspace", "prompt": "Which claim needs a citation?" }`.

## Hermes on another machine over SSH

1. Confirm key auth and the remote binary, from the machine that runs DSH:

   ```sh
   ssh -T -o BatchMode=yes YOUR-SSH-HOST 'hermes --version'
   ssh -T -o BatchMode=yes YOUR-SSH-HOST 'hermes -p YOUR-PROFILE --version'
   ```

   The host key must already be in `known_hosts`. With `BatchMode=yes`, an unknown host key is an error, not a prompt.

2. Write the config:

   ```sh
   mkdir -p ~/.dsh
   cat > ~/.dsh/hermes-acp.json <<'JSON'
   {
     "host": "YOUR-SSH-HOST",
     "profile": "YOUR-PROFILE",
     "approval": "edits",
     "timeoutMs": 300000
   }
   JSON
   ```

   Or copy `hermes-acp.example.json` and edit it. If you use Hermes' default profile, omit `-p YOUR-PROFILE` and the `profile` key. For a workstation on a tailnet, `YOUR-SSH-HOST` can be the tailnet name; no address belongs in a file you might publish.

3. Call `hermes_status` again. The transport should read `ssh YOUR-SSH-HOST`, and the version probe should return the remote `hermes --version` output.

4. Run a task on the remote machine. Paths in `cwd` and in the prompt are remote paths:

   ```json
   {
     "prompt": "Summarise the git log of /home/you/src/project for the last 20 commits.",
     "cwd": "/home/you/src/project",
     "timeout_s": 600
   }
   ```

## Named sessions

`hermes_chat` gives a conversation a stable name. The mapping name → ACP session id is written to `$DSH_HOME/state/dsh-hermes-acp/sessions.json` (mode `0600`).

```json
{ "session": "release-audit", "prompt": "List the checks you would run before a release." }
```

```json
{ "session": "release-audit", "prompt": "Run check 1 now." }
```

The second call reuses the live child process when there is one, or after a restart calls `session/load` for the stored ACP session id. If the agent cannot load it, the bridge starts a new session and logs the fallback; the result tells you which happened.

Inspect and clean up:

```json
{ "action": "list" }
```

```json
{ "action": "delete", "session": "release-audit" }
```

To restart a conversation with the same name but no history, pass `"reset": true` on the next `hermes_chat` call.

## The MCP shim

If the harness in front of you is not DSH, run the same bridge as an MCP server:

```sh
node ~/src/dsh-hermes-acp/mcp/server.js
# or, from inside a checkout
node ./mcp/server.js
```

Point the host at that command and path. The `hermes-acp-mcp` bin is published with the package; until then, use the script path.

Both surfaces read the same config file and state directory, so a session named `release-audit` is the same session from either one.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `hermes_status` shows `hermes.ok: false` | `hermes` not on `PATH` for a non-interactive shell, or wrong `command` | Use an absolute path in `command`; check with `ssh -T -o BatchMode=yes YOUR-SSH-HOST 'command -v hermes'` |
| `Permission denied (publickey)` | Key not accepted, or no agent loaded | `ssh-add -l`; add the key to the far side's `authorized_keys` |
| `Host key verification failed` | Unknown host in `known_hosts` | `ssh-keyscan -t ed25519 YOUR-SSH-HOST >> ~/.ssh/known_hosts`, then verify the fingerprint |
| `no response to session/new within 60000 ms` | Remote `hermes` started but never answered | Run `hermes acp --accept-hooks` by hand on the far side and look at stderr |
| `cannot start ... ENOENT` | Local command missing, or `ssh` not installed | Check `command` and `ssh` on the DSH machine |
| Calls fail after a config edit | A typo makes the config unreadable | `node -e "JSON.parse(require('fs').readFileSync(process.env.HOME + '/.dsh/hermes-acp.json','utf8')); console.log('valid')"` |
| A chat lost its context after a restart | Far side cannot load sessions, so the bridge started fresh | Expected fallback; check the bridge log line, or keep the turn short |
| Config changes seem ignored | Plugin row config or env var wins over the file | Check precedence in [Configuration](../README.md#configuration); `hermes_status` reports the config path used |
| Timeout on a long task | Default deadline is 300 s | Raise `timeoutMs`, or pass a larger `timeout_s` (capped by `timeoutMs`) |

More: [docs/DESIGN.md](DESIGN.md) for failure behavior, [docs/SECURITY.md](SECURITY.md) for the trust model.
