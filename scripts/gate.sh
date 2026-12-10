#!/usr/bin/env bash
# The one gate for dsh-hermes-acp.
#
# Steps, all reported, exit non-zero if any fails:
#   [a] node --check every JS file (index.js, lib/, mcp/, test/)
#   [b] npm test, when test/ exists
#   [c] generic private-data scan over tracked files (or the working tree before
#       git init): CGNAT/tailnet IPs, GitHub/Slack/OpenAI/AWS token shapes,
#       private-key headers, and a project token assignment
#   [c2] local private-data patterns, only if the operator opted in by creating
#        ${DSH_HOME:-$HOME/.dsh}/hermes-acp-gate-patterns.txt; one extended
#        regex per line, blank lines and # comments ignored. Values are never
#        echoed, only a count.
#
# The public script must not itself contain private values, so personal host
# names and profile names belong in the local patterns file, not here. That is
# is exempt from the generic patterns.
#
# Deliberately no `set -e`: the point is to run every step and report all of
# them, not to stop at the first red line. macOS/BSD friendly: POSIX grep/find,
# no GNU-only flags, bash 3.2.
#
# Usage: bash scripts/gate.sh    (or: npm run gate)
# Exits: 0 all steps pass or skip, 1 any failure.

set -uo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || { echo "gate: cannot enter $REPO_ROOT" >&2; exit 1; }

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/dsh-hermes-acp-gate.XXXXXX")" || {
  echo "gate: cannot create a temporary directory" >&2
  exit 1
}
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT INT TERM

FAILED=0
report() { # report <STATUS> <label> <detail>
  printf '%-5s %-28s %s\n' "$1" "$2" "$3"
}
pass() { report PASS "$1" "$2"; }
fail() { report FAIL "$1" "$2"; FAILED=1; }
skip() { report SKIP "$1" "$2"; }

# [a] syntax -----------------------------------------------------------------
step_syntax() {
  local label="[a] node --check"
  local list="$TMP_DIR/js-files.txt" f count=0 bad=0
  : > "$list"

  if ! command -v node >/dev/null 2>&1; then
    fail "$label" "node not found on PATH"
    return
  fi
  [ -f "$REPO_ROOT/index.js" ] && printf '%s\n' "$REPO_ROOT/index.js" >> "$list"
  for dir in lib mcp test; do
    [ -d "$REPO_ROOT/$dir" ] && find "$REPO_ROOT/$dir" -type f -name '*.js' >> "$list" 2>/dev/null
  done

  while IFS= read -r f; do
    [ -n "$f" ] || continue
    count=$((count + 1))
    if ! node --check "$f" > "$TMP_DIR/node-check.log" 2>&1; then
      bad=$((bad + 1))
      printf '  SYNTAX ERROR: %s\n' "${f#"$REPO_ROOT"/}"
      sed 's/^/    /' "$TMP_DIR/node-check.log"
    fi
  done < "$list"

  if [ "$count" -eq 0 ]; then
    skip "$label" "no JS files found yet"
  elif [ "$bad" -eq 0 ]; then
    pass "$label" "$count file(s) parsed"
  else
    fail "$label" "$bad of $count file(s) do not parse"
  fi
}

# [b] tests ------------------------------------------------------------------
step_tests() {
  local label="[b] npm test"
  local log="$TMP_DIR/npm-test.log" summary
  if [ ! -d "$REPO_ROOT/test" ]; then
    skip "$label" "no test/ directory"
    return
  fi
  if ! command -v npm >/dev/null 2>&1; then
    fail "$label" "npm not found on PATH"
    return
  fi
  if ( cd "$REPO_ROOT" && npm test ) > "$log" 2>&1; then
    summary="$(grep -E '^# (pass|fail) ' "$log" | tr '\n' ' ' | sed 's/ *$//')"
    [ -n "$summary" ] || summary="exit 0"
    pass "$label" "$summary"
  else
    fail "$label" "exit non-zero"
    tail -n 40 "$log" | sed 's/^/    /'
  fi
}

# [c] generic private-data scan ----------------------------------------------
# Token shapes are matched as full tokens, not bare prefixes, so a document
# that merely names a prefix (this file included) does not trip the gate.
PATTERNS=(
  '100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]{1,3}\.[0-9]{1,3}'
  'gh[op]_[A-Za-z0-9]{20,}'
  'github_pat_[A-Za-z0-9_]{20,}'
  '(^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}'
  'xox[abprs]-[A-Za-z0-9-]{10,}'
  'AKIA[0-9A-Z]{16}'
  'BEGIN [A-Z ]*PRIVATE KEY'
  "HERMES_LINK_TOKEN[[:space:]]*[=:][[:space:]]*[\"']?[A-Za-z0-9_+./-]{8,}"
)
# 1 = ignore a hit whose line is obviously a placeholder, not a real secret.
PATTERN_FILTER=(0 0 0 0 0 0 0 1)

build_file_list() { # populates $TMP_DIR/scan-files.txt with repo-relative paths
  local list="$TMP_DIR/scan-files.txt"
  : > "$list"
  if git -C "$REPO_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$REPO_ROOT" ls-files > "$list" 2>/dev/null || true
  fi
  if [ ! -s "$list" ]; then
    ( cd "$REPO_ROOT" && find . \
      \( -path './.git' -o -path './node_modules' \) -prune -o -type f -print ) |
      sed 's#^\./##' > "$list"
  fi
}

step_scan() {
  local label="[c] private-data scan"
  local files="$TMP_DIR/scan-files.txt" rel hits total=0 i pattern filter
  build_file_list

  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    [ -f "$REPO_ROOT/$rel" ] || continue
    i=0
    while [ "$i" -lt "${#PATTERNS[@]}" ]; do
      pattern="${PATTERNS[$i]}"
      filter="${PATTERN_FILTER[$i]}"
      i=$((i + 1))
      hits="$(grep -HnEI -- "$pattern" "$REPO_ROOT/$rel" 2>/dev/null || true)"
      [ -n "$hits" ] || continue
      if [ "$filter" -eq 1 ]; then
        hits="$(printf '%s\n' "$hits" |
          grep -viE '<|replace|example|your[-_ ]|xxxx|\.\.\.|changeme|redacted|placeholder|dummy' || true)"
        [ -n "$hits" ] || continue
      fi
      total=$((total + $(printf '%s\n' "$hits" | wc -l | tr -d ' ')))
      printf '%s\n' "$hits" | sed "s#^$REPO_ROOT/##" | awk 'NR <= 20'
    done
  done < "$files"

  if [ "$total" -gt 0 ]; then
    fail "$label" "$total match(es) in tracked files"
  else
    pass "$label" "$(wc -l < "$files" | tr -d ' ') file(s) clean"
  fi
}

# [c2] local private-data patterns -------------------------------------------
# Opt-in, machine-local, never committed. Each line is an extended regex. The
# values are deliberately not echoed: the count and the file:line are enough to
# find the leak without printing the secret that defines it.
local_patterns_file() {
  if [ -n "${DSH_HOME:-}" ]; then
    printf '%s/hermes-acp-gate-patterns.txt' "$DSH_HOME"
  elif [ -n "${HOME:-}" ]; then
    printf '%s/.dsh/hermes-acp-gate-patterns.txt' "$HOME"
  fi
}

step_local_scan() {
  local label="[c2] local private patterns:"
  local file count=0 line pattern hits rel lineno invalid=0 total=0 idx=0
  file="$(local_patterns_file)"

  if [ -z "$file" ] || [ ! -f "$file" ]; then
    skip "$label" "none (set \$DSH_HOME/hermes-acp-gate-patterns.txt to enable)"
    return
  fi

  # Validate patterns first, so an invalid regex is a config error, not a
  # silent pass. grep exits 2 on a bad pattern; 1 means valid, no match.
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    idx=$((idx + 1))
    printf '' | grep -E -- "$line" >/dev/null 2>&1
    if [ "$?" -eq 2 ]; then
      invalid=$((invalid + 1))
      printf '  local pattern #%s is not a valid extended regex\n' "$idx"
    else
      count=$((count + 1))
    fi
  done < "$file"

  if [ "$invalid" -gt 0 ]; then
    fail "$label" "$invalid invalid pattern(s) in the local patterns file"
    return
  fi
  if [ "$count" -eq 0 ]; then
    skip "$label" "file has no patterns"
    return
  fi

  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    [ -f "$REPO_ROOT/$rel" ] || continue
    idx=0
    while IFS= read -r pattern || [ -n "$pattern" ]; do
      case "$pattern" in ''|'#'*) continue ;; esac
      idx=$((idx + 1))
      hits="$(grep -HnEI -- "$pattern" "$REPO_ROOT/$rel" 2>/dev/null || true)"
      [ -n "$hits" ] || continue
      while IFS= read -r hit; do
        [ -n "$hit" ] || continue
        lineno="$(printf '%s\n' "$hit" | sed "s#^$REPO_ROOT/##" | cut -d: -f2)"
        printf '  %s:%s (local pattern #%s)\n' "$rel" "$lineno" "$idx"
        total=$((total + 1))
      done <<EOF
$hits
EOF
    done < "$file"
  done < "$TMP_DIR/scan-files.txt"

  if [ "$total" -gt 0 ]; then
    fail "$label" "$count checked, $total match(es)"
  else
    pass "$label" "$count checked"
  fi
}

printf 'dsh-hermes-acp gate\n'
printf 'repo: %s\n\n' "$REPO_ROOT"

step_syntax
step_tests
step_scan
step_local_scan

printf '\n'
if [ "$FAILED" -eq 0 ]; then
  printf 'GATE: PASS\n'
  exit 0
fi
printf 'GATE: FAIL\n'
exit 1
