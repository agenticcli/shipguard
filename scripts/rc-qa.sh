#!/usr/bin/env bash
# rc-qa.sh - release candidate (rc) QA of the packed CLI tarball (plan WP-06).
#
#   rc-qa.sh [--out DIR] [--offline]
#
# An rc is ALWAYS a local `npm pack` tarball of packages/cli: nothing is published to npm, not even a prerelease.
# Build it first:  pnpm --filter @agenticcli/shipguard run build:publish
# Steps (each fails closed, exit 1; usage error exit 2):
#   1. dist/cli.js exists and `--version` equals packages/cli/package.json.
#   2. `npm pack --ignore-scripts` into --out (default: a new temp dir) and sha256 of the tarball.
#   3. The tarball holds package.json, dist/cli.js and LICENSE, and its package.json version is the same version.
#   4. Clean install of that tarball in an empty folder (`npm install --ignore-scripts`, needs the npm registry for the
#      runtime dependencies), then `shipguard --version` and `shipguard scan --json` on a tiny clean project: exit 0,
#      the JSON names this version and the verdict is SAFE_TO_SHIP. Telemetry off, safe mode, HOME in the temp dir.
#      --offline (no registry): the tarball is unpacked and runs on this checkout's node_modules instead; a NOTE says so.
# Last line: RC-QA|PASS|<version>|sha256=<64 hex>|<tarball path>   or   RC-QA|FAIL|<reason>
# The go message for a release names this sha256. It writes only inside --out and its own temp dirs.
set -euo pipefail

export SHIPGUARD_TELEMETRY=0 DO_NOT_TRACK=1 SHIPGUARD_SAFE_MODE=1

OUT=""; OFFLINE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) OUT="${2:-}"; shift 2 ;;
    --offline) OFFLINE=1; shift ;;
    *) echo "usage: rc-qa.sh [--out DIR] [--offline]" >&2; exit 2 ;;
  esac
done

ROOT="$(git rev-parse --show-toplevel)"
CLI_DIR="$ROOT/packages/cli"
die() { echo "rc-qa: FAIL: $*" >&2; echo "RC-QA|FAIL|$*"; exit 1; }

[[ -n "$OUT" ]] || OUT="$(mktemp -d)"
mkdir -p "$OUT"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

[[ -f "$CLI_DIR/dist/cli.js" ]] || die "packages/cli/dist/cli.js missing: run pnpm --filter @agenticcli/shipguard run build:publish first"
VERSION="$(node -p "require('$CLI_DIR/package.json').version")"
[[ "$(node "$CLI_DIR/dist/cli.js" --version)" == "$VERSION" ]] || die "dist/cli.js --version is not $VERSION (stale build)"

PACK_JSON="$(cd "$CLI_DIR" && npm pack --ignore-scripts --json --pack-destination "$OUT")" || die "npm pack failed"
TARBALL="$OUT/$(printf '%s' "$PACK_JSON" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.stdout.write(JSON.parse(d)[0].filename)}catch(e){console.error("unreadable npm pack output: "+e.message);process.exit(1)}})')" \
  || die "could not read the tarball name from npm pack"
[[ -f "$TARBALL" ]] || die "tarball $TARBALL not found after npm pack"
SHA256="$(sha256sum "$TARBALL" | cut -d' ' -f1)"
[[ "$SHA256" =~ ^[0-9a-f]{64}$ ]] || die "could not compute the tarball sha256"

mkdir "$WORK/unpacked"
tar -xzf "$TARBALL" -C "$WORK/unpacked" || die "tarball does not unpack"
for f in package/package.json package/dist/cli.js package/LICENSE; do
  [[ -f "$WORK/unpacked/$f" ]] || die "tarball is missing $f"
done
[[ "$(node -p "require('$WORK/unpacked/package/package.json').version")" == "$VERSION" ]] || die "packed package.json version is not $VERSION"

PROJECT="$WORK/project"
mkdir "$PROJECT" "$WORK/home"
printf '{"name":"rc-qa-clean","version":"1.0.0"}\n' > "$PROJECT/package.json"
printf 'console.log("hello")\n' > "$PROJECT/index.js"
git -C "$PROJECT" init -q

if [[ "$OFFLINE" == "1" ]]; then
  echo "NOTE: --offline: running the unpacked tarball on this checkout's node_modules, not on a fresh npm install" >&2
  ln -s "$CLI_DIR/node_modules" "$WORK/unpacked/package/node_modules"
  BIN="$WORK/unpacked/package/dist/cli.js"
else
  mkdir "$WORK/install"
  printf '{"name":"rc-qa-install","version":"1.0.0","private":true}\n' > "$WORK/install/package.json"
  (cd "$WORK/install" && HOME="$WORK/home" npm install --ignore-scripts --no-audit --no-fund "$TARBALL" >/dev/null) || die "clean install of the tarball failed (needs the npm registry; use --offline without one)"
  BIN="$WORK/install/node_modules/@agenticcli/shipguard/dist/cli.js"
  [[ -f "$BIN" ]] || die "installed package has no dist/cli.js"
fi

[[ "$(HOME="$WORK/home" node "$BIN" --version)" == "$VERSION" ]] || die "the packed CLI --version is not $VERSION"
SCAN_RC=0
(cd "$PROJECT" && HOME="$WORK/home" node "$BIN" scan --json >"$WORK/scan.json" 2>"$WORK/scan.err") || SCAN_RC=$?
[[ "$SCAN_RC" -eq 0 ]] || die "scan of the clean project exited $SCAN_RC: $(head -c 300 "$WORK/scan.err")"
node -e '
  const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (j.cliVersion !== process.argv[2]) { console.error("scan JSON cliVersion is " + j.cliVersion); process.exit(1); }
  if (!j.verdict || j.verdict.value !== "SAFE_TO_SHIP") { console.error("clean project verdict is " + (j.verdict && j.verdict.value)); process.exit(1); }
' "$WORK/scan.json" "$VERSION" || die "scan --json on the clean project is not as expected (see the line above)"

echo "RC-QA|PASS|$VERSION|sha256=$SHA256|$TARBALL"
