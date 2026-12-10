# Contributing

This repository is public and generic. Every commit is a public statement: it must contain no real host name, address, profile name, token, or personal path. Read [docs/SECURITY.md](docs/SECURITY.md) and [docs/DESIGN.md](docs/DESIGN.md) before changing transport, config, or state.

## Development setup

```sh
git clone https://github.com/aporb/dsh-hermes-acp ~/src/dsh-hermes-acp
cd ~/src/dsh-hermes-acp
node --version        # 20 or newer
npm test              # unit tests, no network, no real Hermes needed
npm run mcp           # start the MCP stdio server from the checkout
```

There is no install step: the package has no runtime dependencies. For a manual end-to-end check, install the checkout into a DSH profile:

```sh
dsh plugin add ~/src/dsh-hermes-acp
```

## Stage-gated workflow

The five stages from [docs/DESIGN.md](docs/DESIGN.md#stage-gated-workflow) apply to every pull request. In short:

| Stage | In a PR |
| --- | --- |
| Research | State what you checked against a real `hermes acp`, or say that the change is docs-only |
| Design | One short paragraph: boundaries touched, state affected, failure behavior, public-data impact |
| Build | Code and tests together. No new runtime dependency without a maintainer decision |
| Verify | `npm test` and `npm run gate` green. Transport or protocol changes need a manual local run and, when remote code changed, a manual SSH run |
| Release | Maintainer only: CHANGELOG entry, version bump, tag |

A protocol change updates `docs/PROTOCOL.md` in the same commit. A security-relevant change updates `docs/SECURITY.md`. A config, install, or default change updates README and QUICKSTART. Documentation changes may skip the research stage but never the public-data scan.

## Gates

| Gate | Command | What it must mean |
| --- | --- | --- |
| Unit tests | `npm test` | Every test under `test/*.test.js` passes; no test reaches a real host |
| Pre-merge gate | `npm run gate` | The full repository gate: tests plus the checks `scripts/gate.sh` performs. It must pass on the commit you want merged |

Install the hook once per clone so the gate runs before every push:

```sh
bash scripts/install-hooks.sh
```

Rules:

- A failing gate is fixed, not skipped. Do not add `--test-skip-pattern` or an environment switch to hide a failure.
- Tests that need a live Hermes are opt-in and read their target from the environment. They are skipped by default and never committed with a real host.
- Do not weaken an assertion to make a flaky test pass; fix the timing or the seam.
- Run both gates after a rebase, not only before it.

## Public-data scan

Run this on the exact tree you are about to commit. It finds shapes, not intent: inspect every hit.

```sh
# IPv4-shaped strings (addresses, masks, version numbers in prose)
git grep -nE '([0-9]{1,3}\.){3}[0-9]{1,3}' -- ':!package-lock.json'

# Common token prefixes and private-key blocks
git grep -nE '(sk-[A-Za-z0-9]|ghp_|gho_|github_pat_|xox[abprs]-|AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY)'

# Home-directory paths; /home/you and /Users/you are placeholders and may pass review
git grep -nE '/(Users|home)/[A-Za-z0-9._-]+/'
git grep -nE '[A-Za-z]:\\Users\\'

# A real bridge config must never be staged
git diff --cached --name-only | grep -E '(^|/)hermes-acp(\.local)?\.json$'
```

Then check the things a regex cannot:

- Host names: no real machine names, tailnet names, or internal DNS names. Use `YOUR-SSH-HOST`, `hermes-box`, `workstation`.
- Addresses: no real IPv4 or IPv6 address, and no overlay-network (tailnet/CGNAT) address.
- Profiles: no personal Hermes profile name. Use `YOUR-PROFILE` or `default`.
- Paths: no absolute path containing a real user name. `/home/you/...` and `~/...` are fine.
- Transcripts: no captured terminal output that includes any of the above.
- Issues and PRs: the same rules apply to text you paste, not only to commits.

If a real value was committed, do not just delete it. Rotate the credential or rename the host first, then rewrite history with the maintainer; a deleted line is still in the git object.

## Commit conventions

Use Conventional Commits:

```
type(scope): imperative summary

Why the change is needed and what behavior changes. Wrap at 72 columns.

Refs: #123
```

| Type | Use for |
| --- | --- |
| `feat` | A user-visible capability, a new tool argument, a new config key |
| `fix` | A wrong behavior, a crash, a broken failure path |
| `docs` | README, `docs/`, comments, examples |
| `test` | Tests only |
| `refactor` | Behavior-preserving restructuring |
| `perf` | A measured improvement |
| `chore` | Tooling, metadata, non-code housekeeping |

Scopes: `acp`, `transport`, `sessions`, `config`, `tools`, `mcp`, `plugin`, `docs`, `security`, `repo`. A breaking change uses `!` (`feat(acp)!: ...`) and states the break in the body.

Subject rules: imperative mood ("add", not "added"), no trailing period, at most 72 characters. One logical change per commit. Do not mix a public-data cleanup with a feature.

## Pull request checklist

- [ ] The PR states the design paragraph and the public-data impact.
- [ ] `npm test` passes locally.
- [ ] `npm run gate` passes locally.
- [ ] Protocol, security, and config docs are updated where behavior changed.
- [ ] The public-data scan is clean, including the PR description.
- [ ] New failure paths return `{ ok: false, error: { code, message } }` and are covered by a test.
- [ ] No runtime dependency was added.
- [ ] The CHANGELOG is not edited by non-maintainers; release entries are written at release time.

## Release process

Maintainer only:

1. All gates green on `main`.
2. Move `## [Unreleased]` entries in [CHANGELOG.md](CHANGELOG.md) under a new `## [<version>] - YYYY-MM-DD` heading.
3. Bump `version` in `package.json` to match.
4. Commit as `chore(repo): release <version>`.
5. Tag `v<version>` and push the tag.

The public install path is the tagged GitHub repository, with the release tarball as the pnpm-11-friendly alternative, so a tag (plus its tarball) is what plugin users consume. Publishing to npm is a separate, maintainer decision.
