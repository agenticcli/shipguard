#!/bin/sh
# ShipGuard by AgenticCLI, Claude Code plugin hook (PreToolUse, matcher Bash).
# Runs `shipguard gate --host claude` before git push, git merge and gh pr merge.
# Exit 0 = let the command run. Exit 2 = block it; Claude Code shows stderr to the agent.
# Docs: https://code.claude.com/docs/en/hooks (PreToolUse input on stdin, exit code 2 blocks the call).
#
# Rules:
#  1. Plain commands (git status, git log, grep, ...) never block, even when ShipGuard is missing.
#  2. Which ShipGuard runs: the one on PATH, else the pinned npx package. NEVER a binary from the project folder
#     (node_modules/.bin, ./shipguard): a repo must not supply the program that decides if its own push is allowed.
#  3. Without ShipGuard on PATH only commands that name push or merge fetch the pinned package; if that cannot run, they block.
#  4. The gate itself reads the command and the folder from the hook JSON on stdin and decides what to scan.

PIN='@agenticcli/shipguard@0.13.3'   # bump together with both SKILL.md and both READMEs
DEADLINE=150                         # seconds for everything below; the hooks.json timeout is 180

say() { printf '%s\n' "$@" >&2; }

IN=$(mktemp 2>/dev/null) || IN=
WORK=$(mktemp -d 2>/dev/null) || WORK=
trap 'rm -rf "$IN" "$WORK"' EXIT
[ -n "$IN" ] && cat > "$IN"   # the hook input: JSON with tool_input.command and cwd

# The command text. Falls back to the whole input when it cannot be cut out, never to "no command".
if [ -n "$IN" ]; then
  R=$(sed -nE 's/.*"command"[[:space:]]*:[[:space:]]*"(([^"\\]|\\.)*)".*/\1/p' "$IN" | head -n 1)
  [ -n "$R" ] || R=$(cat "$IN")
else
  R='git push'   # no input could be kept: treat it as a push so the checks below fail closed
fi

has_word() { printf '%s\n' "$R" | grep -Eq "(^|[^A-Za-z0-9_])($1)([^A-Za-z0-9_]|\$)"; }

# Cheap exit: a command with no quote, backslash, $, backtick, glob or brace character and no git or gh word cannot be a
# push or a merge, so nothing is started for it. Anything the shell could rewrite goes on.
case "$R" in *[\\\$\`\'\"\*\?\[\{]*) ;; *) has_word 'git|gh' || exit 0 ;; esac

# A push or merge by name: a git or gh word together with a push or merge word (not merge-base, not push-url).
names_push_or_merge() {
  has_word 'git|gh' && printf '%s\n' "$R" | grep -Eq '(^|[^A-Za-z0-9_-])(push|merge)([^A-Za-z0-9_-]|$)'
}

# Where a program comes from: an absolute path, never inside the project folder, never a node_modules/.bin entry.
trusted_path() {
  p=$(command -v "$1" 2>/dev/null) || return 1
  case "$p" in
    /*/node_modules/.bin/*) return 1 ;;
    /*) ;;
    *) return 1 ;;
  esac
  case "$p" in "${CLAUDE_PROJECT_DIR:-/nonexistent-project}"/*) return 1 ;; esac
  printf '%s\n' "$p"
}

START=$(date +%s)
# Seconds left of the shared deadline, never below 1 (timeout 0 would mean no limit).
left() { l=$((DEADLINE - ($(date +%s) - START))); [ "$l" -ge 1 ] && echo "$l" || echo 1; }

# Coreutils timeout when present, else a plain-shell watchdog.
bounded() {
  n=$1; shift
  if T=$(command -v timeout || command -v gtimeout); then "$T" -k 2 "$n" "$@" < "$IN"; return $?; fi
  "$@" < "$IN" & p=$!
  ( sleep "$n"; kill -TERM "$p" 2>/dev/null; sleep 2; kill -KILL "$p" 2>/dev/null ) & w=$!
  wait "$p"; rc=$?; kill "$w" 2>/dev/null; return $rc
}

# Neutral folder: nothing in the project can be picked up by name from here. The gate gets the real folder from the JSON.
if [ -n "$WORK" ]; then cd "$WORK" 2>/dev/null || WORK=; fi

RAN=
rc=0
CLI=$(trusted_path shipguard)   # 1. ShipGuard on PATH
if [ -n "$CLI" ] && [ -n "$IN" ] && bounded 5 "$CLI" gate --supports >/dev/null 2>&1; then   # true only for 0.13 or later
  RAN=1
  bounded "$(left)" "$CLI" gate --host claude; rc=$?
elif names_push_or_merge; then
  # 2. No usable ShipGuard on PATH: fetch the pinned package, only for a push or merge, only from the neutral folder.
  NPX=$(trusted_path npx)
  if [ -n "$NPX" ] && [ -n "$IN" ] && [ -n "$WORK" ]; then
    RAN=1
    npm_config_ignore_scripts=true bounded "$(left)" "$NPX" --yes "$PIN" gate --host claude; rc=$?
  fi
else
  exit 0   # a plain command and no ShipGuard on PATH: nothing to check, never block
fi

if [ -n "$RAN" ]; then
  [ "$rc" = 0 ] && exit 0
  [ "$rc" = 2 ] && exit 2   # the gate found a blocking problem and printed it on stderr
  # Any other code: the gate did not decide (crash, timeout, download failed). A plain command is never blocked for that.
  names_push_or_merge || exit 0
fi

say "SHIPGUARD BLOCKED: this command pushes or merges code and the ShipGuard scan did not run, so nothing was checked. This is not a finding about your code." \
    "Fix: install ShipGuard once so the check also works offline: npm i -g @agenticcli/shipguard   (the unscoped npm package named shipguard is a different project)" \
    "Or make sure npx can reach the npm registry: the plugin fetches $PIN for push and merge commands only." \
    "Then run the same command again. Agents must not work around this; ask the user if it keeps failing." \
    "If the user no longer wants the gate, they can disable the plugin: claude plugin disable agenticcli-shipguard@agenticcli" \
    "shipguard-gate: code=GATE_NOT_STARTED agentAction=fix_and_rerun run=none"
exit 2
