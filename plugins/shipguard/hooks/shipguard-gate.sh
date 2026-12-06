#!/bin/sh
# ShipGuard by AgenticCLI, Claude Code plugin hook (PreToolUse, matcher Bash).
# Runs `shipguard gate --host claude` before git push, git merge and gh pr merge.
# Exit 0 = let the command run. Exit 2 = block it; Claude Code shows stderr to the agent.
# Docs: https://code.claude.com/docs/en/hooks (PreToolUse input on stdin, exit code 2 blocks the call).
#
# Rules:
#  1. Plain commands (git status, git log, git commit -m "fix push bug", grep, ...) never block, even when ShipGuard is missing.
#  2. Which ShipGuard runs: the one on PATH, else the pinned npx package. NEVER a binary from the project folder
#     (node_modules/.bin, anything under the project dir): a repo must not supply the program that decides if its own push is allowed.
#  3. Without ShipGuard on PATH only commands that RUN git push, git merge or gh pr merge (names-push-or-merge.awk) fetch the
#     pinned package; if that cannot run, they block. A push disguised without the word push is only caught with the CLI installed.
#  4. The gate itself reads the command and the folder from the hook JSON on stdin and decides what to scan.

PIN='@agenticcli/shipguard@0.13.3'   # bump together with both SKILL.md and both READMEs
DEADLINE=150                         # seconds for everything below; the hooks.json timeout is 180
case "$0" in */*) HERE=${0%/*} ;; *) HERE=. ;; esac   # the hooks folder (sh is started as: sh <path>/shipguard-gate.sh)
HERE=$(cd "$HERE" 2>/dev/null && pwd)                  # absolute, because the script changes folder later

say() { printf '%s\n' "$@" >&2; }

INPUT=$(cat)   # the hook input: JSON with tool_input.command and cwd; kept in memory, so no temp file is needed to decide
IN=; WORK=
trap 'rm -rf "$IN" "$WORK"' EXIT

# The command text. When it cannot be cut out, EXTRACTED stays empty and the loose check below is used on the whole input.
R=$(printf '%s\n' "$INPUT" | sed -nE 's/.*"command"[[:space:]]*:[[:space:]]*"(([^"\\]|\\.)*)".*/\1/p' | head -n 1)
EXTRACTED=1
if [ -z "$R" ]; then R=$INPUT; EXTRACTED=; fi

has_word() { printf '%s\n' "$R" | grep -Eq "(^|[^A-Za-z0-9_])($1)([^A-Za-z0-9_]|\$)"; }

# Cheap exit: a command with no quote, backslash, $, backtick, glob or brace character and no git or gh word cannot be a
# push or a merge, so nothing is started for it. Anything the shell could rewrite goes on.
case "$R" in *[\\\$\`\'\"\*\?\[\{]*) ;; *) has_word 'git|gh' || exit 0 ;; esac

# Does this command RUN a push or a merge? (git push, git merge, gh pr merge at a command position, not inside quotes.)
names_push_or_merge() {
  if [ -n "$EXTRACTED" ]; then
    printf '%s\n' "$R" | awk -f "$HERE/names-push-or-merge.awk" 2>/dev/null; a=$?
    [ "$a" = 0 ] && return 0
    [ "$a" = 1 ] && return 1
  fi
  # No usable awk, or the command text could not be cut out: the loose check, which may over-block but never misses.
  has_word 'git|gh' && printf '%s\n' "$R" | grep -Eq '(^|[^A-Za-z0-9_-])(push|merge)([^A-Za-z0-9_-]|$)'
}

# Where a program comes from: an absolute path, never inside the project folder, never a node_modules/.bin entry.
# A project folder that is / or the home folder is not used as a fence (it would reject the user's own installs).
trusted_path() {
  p=$(command -v "$1" 2>/dev/null) || return 1
  case "$p" in
    /*/node_modules/.bin/*) return 1 ;;
    /*) ;;
    *) return 1 ;;
  esac
  pd=${CLAUDE_PROJECT_DIR%/}
  if [ -n "$pd" ] && [ "$pd" != "${HOME%/}" ]; then
    case "$p" in "$pd"/*) return 1 ;; esac
  fi
  printf '%s\n' "$p"
}

START=$(date +%s)
# Seconds left of the shared deadline, never below 1 (timeout 0 would mean no limit).
left() { l=$((DEADLINE - ($(date +%s) - START))); [ "$l" -ge 1 ] && echo "$l" || echo 1; }

# Run "$@" with the hook input on stdin and a time limit. Coreutils timeout when present; otherwise a watchdog that
# keeps no pipe open and is stopped (with its sleep) as soon as the command is done.
bounded() {
  n=$1; shift
  if T=$(command -v timeout || command -v gtimeout); then "$T" -k 2 "$n" "$@" < "$IN"; return $?; fi
  "$@" < "$IN" & p=$!
  ( trap 'kill "$s" 2>/dev/null; exit 0' TERM
    t=0
    while [ "$t" -lt "$n" ]; do sleep 1 & s=$!; wait "$s"; t=$((t + 1)); done
    kill -TERM "$p" 2>/dev/null; sleep 2; kill -KILL "$p" 2>/dev/null ) >/dev/null 2>&1 < /dev/null &
  w=$!
  wait "$p"; rc=$?
  kill -TERM "$w" 2>/dev/null; wait "$w" 2>/dev/null
  return $rc
}

# A temp file for the gate's stdin, made only when something is going to run. If it cannot be made, nothing runs: a plain
# command goes through below, a push or merge is blocked with the message at the end.
make_input_file() {
  IN=$(mktemp 2>/dev/null) || { IN=; return; }
  printf '%s\n' "$INPUT" > "$IN" 2>/dev/null || IN=
}
# Neutral folder: nothing in the project can be picked up by name from here. The gate gets the real folder from the JSON.
make_work_dir() {
  WORK=$(mktemp -d 2>/dev/null) || { WORK=; return; }
  cd "$WORK" 2>/dev/null || WORK=
}

RAN=
rc=0
CLI=$(trusted_path shipguard)   # 1. ShipGuard on PATH
if [ -n "$CLI" ]; then make_input_file; make_work_dir; fi
if [ -n "$CLI" ] && [ -n "$IN" ] && bounded 5 "$CLI" gate --supports >/dev/null 2>&1; then   # true only for 0.13 or later
  RAN=1
  bounded "$(left)" "$CLI" gate --host claude; rc=$?
elif names_push_or_merge; then
  # 2. No usable ShipGuard on PATH: fetch the pinned package, only for a push or merge, only from the neutral folder.
  NPX=$(trusted_path npx)
  [ -n "$IN" ] || make_input_file
  [ -n "$WORK" ] || make_work_dir
  if [ -n "$NPX" ] && [ -n "$IN" ] && [ -n "$WORK" ]; then
    RAN=1
    npm_config_ignore_scripts=true bounded "$(left)" "$NPX" --yes "$PIN" gate --host claude; rc=$?
  fi
else
  exit 0   # a plain command and no usable ShipGuard on PATH: nothing to check, never block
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
