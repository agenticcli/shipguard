#!/usr/bin/env bash
# release-gate.sh — Pre-publish gate for @agenticcli/shipguard
# Referenced by packages/cli/package.json prepublishOnly.
# ALL gates must PASS (exit 0) before npm publish proceeds.
# A gate failure exits non-zero → npm aborts the publish.

set -euo pipefail

# Never ping production analytics from the gate: G2 runs the built CLI, G8 runs the self-scan
# (vitest also forces this via tests/setup/no-telemetry.ts).
export SHIPGUARD_TELEMETRY=0
export DO_NOT_TRACK=1

CLI_DIR="$(git rev-parse --show-toplevel)/packages/cli"
DIST="$CLI_DIR/dist/cli.js"
PKG="$CLI_DIR/package.json"

# DRY RUN (RELEASE_GATE_DRY_RUN=1): run every gate against a local/dev build, report each result,
# never stop at the first failure, and NEVER write the publish sentinel. Exit 1 if any gate failed. It
# skips only what cannot run locally: the published-provenance check on a dev build (G2c) and the npm audit
# when the registry is unreachable (G10); both print SKIP. Every input check a real run makes (the committed
# Pro scan number in G9, release facts) runs in a dry run too. For rehearsals and CI — it can never
# authorise a release.
DRY_RUN="${RELEASE_GATE_DRY_RUN:-0}"
GATE_FAILURES=0
gate_fail() {
  if [[ "$DRY_RUN" == "1" ]]; then
    GATE_FAILURES=$((GATE_FAILURES + 1))
    echo "  (dry run: continuing after failure)" >&2
  else
    exit 1
  fi
}

echo "=== ShipGuard release-gate ==="
[[ "$DRY_RUN" == "1" ]] && echo "*** DRY RUN — no sentinel will be written; result cannot authorise a release ***"

# Gate 1: dist/cli.js must exist
if [[ ! -f "$DIST" ]]; then
  echo "FAIL [G1] dist/cli.js not found — run pnpm build first" >&2
  gate_fail
fi
echo "PASS [G1] dist/cli.js exists"

# Gate 2: --version must match package.json version
PKG_VERSION="$(node -e "const p=require('$PKG');process.stdout.write(p.version)")"
CLI_VERSION="$(node "$DIST" --version 2>/dev/null)"
if [[ "$PKG_VERSION" != "$CLI_VERSION" ]]; then
  echo "FAIL [G2] version mismatch: package.json=$PKG_VERSION dist/cli.js=$CLI_VERSION" >&2
  gate_fail
fi
echo "PASS [G2] version match: $PKG_VERSION"

# Pre-flight (dry run only): the release.yml step "Release facts agree" runs before this script in CI, so a
# rehearsal must run it too. Then list what only the CI release workflow can check.
if [[ "$DRY_RUN" == "1" ]]; then
  if bash "$(git rev-parse --show-toplevel)/scripts/release-facts.sh" check --tag "v$PKG_VERSION" >&2; then
    echo "PASS [pre-flight] release facts agree for v$PKG_VERSION"
  else
    echo "FAIL [pre-flight] release facts disagree for v$PKG_VERSION (see the lines above)" >&2
    gate_fail
  fi
  echo "NOTE [pre-flight] CI only, not checked here: tag commit is an ancestor of origin/main; tag == package.json version; npm >= 11.5.1;"
  echo "     OIDC trusted publishing + provenance (publish job, environment npm-publish); tarball sha256 hand-off; release-facts emit (registry)."
fi

# Gate 2b: cli-facts.json must exist, parse as valid JSON, and match package.json version
CLI_FACTS="$CLI_DIR/dist/cli-facts.json"
if [[ ! -f "$CLI_FACTS" ]]; then
  echo "  Generating cli-facts.json..." >&2
  node "$CLI_DIR/scripts/gen-cli-facts.mjs" >&2
fi
if [[ ! -f "$CLI_FACTS" ]]; then
  echo "FAIL [G2b] dist/cli-facts.json missing — gen-cli-facts.mjs did not produce it" >&2
  gate_fail
fi
# Validate JSON and version match
FACTS_VERSION="$(node -e "
  const fs=require('fs');
  let facts;
  try { facts=JSON.parse(fs.readFileSync('$CLI_FACTS','utf-8')); }
  catch(e) { process.stderr.write('invalid JSON: '+e.message+'\n'); process.exit(1); }
  process.stdout.write(facts.version||'');
" 2>&1)"
NODE_EXIT=$?
if [[ $NODE_EXIT -ne 0 ]]; then
  echo "FAIL [G2b] dist/cli-facts.json is not valid JSON: $FACTS_VERSION" >&2
  gate_fail
fi
if [[ "$PKG_VERSION" != "$FACTS_VERSION" ]]; then
  echo "FAIL [G2b] cli-facts.json version mismatch: package.json=$PKG_VERSION facts=$FACTS_VERSION" >&2
  gate_fail
fi
echo "PASS [G2b] cli-facts.json valid, version=$FACTS_VERSION"

# Gate 2c: the artifact must be a PUBLISHED build. A plain `pnpm build` is a dev build, which by design
# never pings the production analytics endpoint; shipping one would silently blind all usage metrics
# (and `pnpm build:publish` is what sets the marker). Behavioural check: ask the built binary.
GATE_TMP="$(mktemp -d)"
PROVENANCE="$(cd "$GATE_TMP" && HOME="$GATE_TMP" node "$DIST" telemetry status --json 2>/dev/null \
  | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{process.stdout.write(String(JSON.parse(d).provenance))}catch(e){process.stderr.write('unparseable: '+e.message+'\n');process.exit(1)}})")" || PROVENANCE="unreadable"
rm -rf "$GATE_TMP"
if [[ "$DRY_RUN" == "1" && "$PROVENANCE" != "published" ]]; then
  echo "SKIP [G2c] dry run: build provenance is '$PROVENANCE' (a real release requires 'published')"
elif [[ "$PROVENANCE" != "published" ]]; then
  echo "FAIL [G2c] dist/cli.js provenance is '$PROVENANCE', expected 'published' — rebuild with: pnpm --filter @agenticcli/shipguard run build:publish" >&2
  gate_fail
fi
[[ "$PROVENANCE" == "published" ]] && echo "PASS [G2c] build provenance: published"

# Gate 2d: neither the bundle nor the source may contain an unfilled key-ceremony
# placeholder. With one, the CLI cannot verify ANY Pro release (ra-k2-2026 / cf-k2-2026 / k3-2026
# public keys missing). The three public keys live in ONE file, src/core/keyring-ceremony-output.ts,
# which is generated - it is scanned as source too, not only as part of dist.
if ! node "$CLI_DIR/scripts/check-keyring-placeholders.mjs" "$CLI_DIR/dist" "$CLI_DIR/src/core/crypto.ts" "$CLI_DIR/src/core/keyring-ceremony-output.ts"; then
  echo "FAIL [G2d] unfilled key-ceremony placeholder in the keyring — fill in the public keys first" >&2
  gate_fail
else
  echo "PASS [G2d] keyring has no ceremony placeholders"
fi

# Gate 3: No @agenticcli/* runtime imports in bundle (must all be bundled in via noExternal)
# Only real imports count (require/from/import()); string literals such as the npx spec
# '@agenticcli/shipguard@0' are fine. Logic + self-test: scripts/check-bundle-imports.mjs,
# tests/core/bundle-import-guard.test.ts.
if ! node "$CLI_DIR/scripts/check-bundle-imports.mjs" "$DIST"; then
  echo "FAIL [G3] @agenticcli/* runtime import found in dist/cli.js — bundling broken" >&2
  gate_fail
fi
echo "PASS [G3] no @agenticcli/* runtime imports in bundle"

# Gate 4: Tarball size sanity (<= 800 kB packed, the 0.13 budget; the maps carry line mappings only, no
# embedded source text: about 373 kB packed / 1.5 MB unpacked). G9 below checks the full budget list.
# Loud on every failure: a pack error or unparseable output must FAIL the gate, never default to 0.
PACK_ERR="$(mktemp)"
PACK_JSON="$(cd "$CLI_DIR" && npm pack --dry-run --json --ignore-scripts 2>"$PACK_ERR")" || {
  echo "FAIL [G4] npm pack --dry-run failed: $(cat "$PACK_ERR")" >&2
  rm -f "$PACK_ERR"
  gate_fail
}
rm -f "$PACK_ERR"
SIZES="$(printf '%s' "$PACK_JSON" | node -e "
  const chunks=[]; process.stdin.on('data',c=>chunks.push(c)); process.stdin.on('end',()=>{
    let d; try { d=JSON.parse(Buffer.concat(chunks).toString()); }
    catch (e) { console.error('unparseable npm pack output: '+e.message); process.exit(1); }
    const size=d[0]&&d[0].size, unpacked=d[0]&&d[0].unpackedSize;
    if (!Number.isFinite(size) || size<=0 || !Number.isFinite(unpacked) || unpacked<=0) { console.error('npm pack reported no size'); process.exit(1); }
    process.stdout.write(size+' '+unpacked);
  });
")" || {
  echo "FAIL [G4] could not read the packed tarball size" >&2
  gate_fail
}
read -r TARBALL_SIZE UNPACKED_SIZE <<<"$SIZES"
# Plan budgets (the same numbers scripts/check-budgets.mjs enforces in G9; install size <= 7 MB is measured there):
# tarball <= 800 KiB, unpacked <= 3 MiB. The tarball includes the .map files (shipped on purpose, see G5b).
if [[ "${TARBALL_SIZE:-0}" -gt 819200 ]]; then
  echo "FAIL [G4] packed tarball is ${TARBALL_SIZE} bytes — exceeds the 800 KiB budget" >&2
  gate_fail
fi
if [[ "${UNPACKED_SIZE:-0}" -gt 3145728 ]]; then
  echo "FAIL [G4] unpacked package is ${UNPACKED_SIZE} bytes — exceeds the 3 MiB budget" >&2
  gate_fail
fi
echo "PASS [G4] packed tarball ${TARBALL_SIZE} bytes (<= 819200), unpacked ${UNPACKED_SIZE} bytes (<= 3145728)"

# Gate 5: checksum-manifest.json must exist (gen-checksum-manifest.mjs onSuccess)
if [[ ! -f "$CLI_DIR/dist/checksum-manifest.json" ]]; then
  echo "FAIL [G5] dist/checksum-manifest.json missing — rebuild required" >&2
  gate_fail
fi
echo "PASS [G5] checksum-manifest.json present"

# Gate 5b: every dist/*.js has its .map, and the map's sources point into src/ (never node_modules,
# never an absolute path). The maps are shipped on purpose (readable source); a missing or wrong one
# would quietly break the rebuild recipe in REBUILD.md.
if ! node "$CLI_DIR/scripts/check-sourcemaps.mjs" "$CLI_DIR/dist" >&2; then
  echo "FAIL [G5b] source maps missing or pointing outside src/ — see scripts/check-sourcemaps.mjs" >&2
  gate_fail
else
  echo "PASS [G5b] source maps present and resolve to src/"
fi

# Gate 6: re2js must appear in dependencies (not devDependencies) — it's a runtime dep
RE2JS_IN_DEPS=$(node -e "const p=require('$PKG'); process.stdout.write(p.dependencies?.re2js?'yes':'no')" 2>/dev/null || echo "no")
if [[ "$RE2JS_IN_DEPS" != "yes" ]]; then
  echo "FAIL [G6] re2js not found in dependencies — add re2js to runtime deps" >&2
  gate_fail
fi
echo "PASS [G6] re2js in dependencies"

# Gate 7: the offline rule bundle must be present, non-empty, and actually compiled into
# the binary. THIS IS THE GATE THAT WOULD HAVE CAUGHT THE ORIGINAL DEFECT: for months the
# CLI shipped ZERO rules from the governed corpus while the product promised
# anonymous users exactly those rules, and every existing gate passed the whole time,
# because none of them looked at what the artifact contained.
#
# Two separate assertions, because either alone can be true while the product is broken:
#   (a) rules/free-bundle.json exists, parses, and carries >0 rules — the data file;
#   (b) every one of those rule IDs appears inside dist/cli.js — proof the running binary
#       can actually reach them, rather than the file riding along unread.
BUNDLE="$CLI_DIR/rules/free-bundle.json"
if [[ ! -f "$BUNDLE" ]]; then
  echo "FAIL [G7] rules/free-bundle.json missing — the CLI would ship no corpus rules at all" >&2
  gate_fail
fi
BUNDLE_REPORT="$(node -e "
const fs = require('fs');
const b = JSON.parse(fs.readFileSync('$BUNDLE', 'utf-8'));
const ids = b.rules.map(r => r.id);
if (ids.length === 0) { console.error('empty bundle'); process.exit(1); }
if (ids.length !== b.ruleCount) { console.error('ruleCount ' + b.ruleCount + ' != ' + ids.length + ' rules'); process.exit(1); }
const js = fs.readFileSync('$CLI_DIR/dist/cli.js', 'utf-8');
const missing = ids.filter(id => !js.includes(id));
if (missing.length) { console.error('not compiled into dist/cli.js: ' + missing.join(', ')); process.exit(1); }
process.stdout.write(ids.length + ' rules, corpusVersion ' + b.corpusVersion + ', ' + b.contentHash);
")" || {
  echo "FAIL [G7] offline rule bundle is missing, empty, inconsistent, or not compiled into dist/cli.js" >&2
  gate_fail
}
echo "PASS [G7] offline rule bundle: $BUNDLE_REPORT"

# Gate 8: shipped-tree self-scan (slow lane, excluded from the default fast suite).
# Scans exactly the files `npm pack` would publish and requires zero blocking findings and
# `--strict` exit 0 - a package that blocks itself must not ship. See
# packages/cli/tests/slow/shipped-tree-self-scan.slow.test.ts.
if ! (cd "$CLI_DIR" && VITEST_SLOW=1 npx --no-install vitest run tests/slow >&2); then
  echo "FAIL [G8] shipped-tree self-scan raised a blocking finding (or could not run)" >&2
  gate_fail
fi
echo "PASS [G8] shipped-tree self-scan: no blocking findings, --strict exit 0"

# Gate 9: size, speed and network budgets (plan W0). Tarball <= 800 KB, unpacked <= 3 MB, install <= 7 MB,
# direct runtime deps <= 7 and none new, --version <= 250 ms, 812-file scan <= 8 s Free (Pro <= 10 s is
# measured on the release candidate and kept in the local, untracked release/pro-scan-measure.json), RSS <= 300 MB, and 0 public
# fetches in CI, quiet, safe mode and DO_NOT_TRACK. Logic + tests: scripts/check-budgets.mjs, tests/release/budgets.test.ts.
# The Pro scan number is REQUIRED, dry run included: a missing file, a file for another version or a value
# over budget fails (RELEASE_GATE_PRO_SCAN_SECONDS overrides the file).
if ! node "$CLI_DIR/scripts/check-budgets.mjs" --require-pro; then
  echo "FAIL [G9] a size, speed or network budget was breached (or could not be measured)" >&2
  gate_fail
else
  echo "PASS [G9] size, speed and network budgets met"
fi

# Gate 10: npm audit of the production dependency tree (npm audit --omit=dev on the packed CLI as a user installs it). High or critical
# advisories fail unless listed with a reason and expiry in docs/security/audit-allow.txt. An audit that
# cannot run (no network, registry error) FAILS a real release; a dry run only skips it.
AUDIT_RC=0
node "$CLI_DIR/scripts/check-audit.mjs" || AUDIT_RC=$?
if [[ "$AUDIT_RC" -eq 3 && "$DRY_RUN" == "1" ]]; then
  echo "SKIP [G10] dry run: audit unavailable (needs the npm registry); a real release requires it"
elif [[ "$AUDIT_RC" -ne 0 ]]; then
  echo "FAIL [G10] npm audit found an unlisted high or critical advisory, or could not run (exit $AUDIT_RC)" >&2
  gate_fail
else
  echo "PASS [G10] npm audit"
fi

# Gate 11: picomatch is pinned to exact versions in overrides, the lockfile and the PACKED package.json
# (the Socket score item; see docs/security/shipguard.openvex.json). Reads package.json from the real tarball.
PACKED_DIR="$(mktemp -d)"
if (cd "$CLI_DIR" && npm pack --ignore-scripts --pack-destination "$PACKED_DIR" >/dev/null 2>&1) \
   && tar -xzf "$PACKED_DIR"/*.tgz -C "$PACKED_DIR" package/package.json \
   && node "$CLI_DIR/scripts/check-picomatch-pin.mjs" --packed "$PACKED_DIR/package/package.json"; then
  echo "PASS [G11] picomatch pin"
else
  echo "FAIL [G11] picomatch is not pinned (see the lines above)" >&2
  rm -rf "$PACKED_DIR"
  gate_fail
fi
rm -rf "$PACKED_DIR"

# Gate 12: G-PLAN on the extracted `npm pack` output: no plan facts (prices, scan or credit counts, packs,
# trial length) and no banned words ('release gate', 'cloud', 'our servers') anywhere in what ships.
# Fails closed: a missing path or a failed pack is an error, never "clean". Logic + self-test: scripts/g-plan.sh.
if bash "$(git rev-parse --show-toplevel)/scripts/g-plan.sh" --self-test >/dev/null && bash "$(git rev-parse --show-toplevel)/scripts/g-plan.sh" --pack; then
  echo "PASS [G12] G-PLAN: packed CLI holds no plan facts and no banned words"
else
  echo "FAIL [G12] G-PLAN found plan facts or banned words in the packed CLI (or could not run)" >&2
  gate_fail
fi

# Gate 13 (release train): every change fragment in packages/cli/changes/ was assembled into CHANGELOG.md by the
# release PR (scripts/assemble-changelog.mjs --consume); a fragment left over would ship without its release note.
if node "$(git rev-parse --show-toplevel)/scripts/assemble-changelog.mjs" --check-consumed >&2; then
  echo "PASS [G13] no change fragment waiting in packages/cli/changes"
else
  echo "FAIL [G13] change fragments are not assembled into CHANGELOG.md (see the line above)" >&2
  gate_fail
fi

# Gate 14 (release train): the plugin hook, SKILL.md and README pins are ONE version and npm has it. A pin moves only in a
# separate pins PR after npm shows the version: the plugin hook runs `npx --yes <pin>` and blocks the push when that fails.
# Offline: a real release FAILS (exit 3 = could not ask npm), a dry run only skips it, like G10.
PINS_RC=0
node "$(git rev-parse --show-toplevel)/scripts/check-public-main.mjs" pins --require-npm >&2 || PINS_RC=$?
if [[ "$PINS_RC" -eq 3 && "$DRY_RUN" == "1" ]]; then
  echo "SKIP [G14] dry run: npm unreachable, plugin pin not checked against the registry; a real release requires it"
elif [[ "$PINS_RC" -ne 0 ]]; then
  echo "FAIL [G14] plugin pins disagree, are not on npm, or npm could not be asked (exit $PINS_RC)" >&2
  gate_fail
else
  echo "PASS [G14] plugin pins agree and npm has the version"
fi

if [[ "$DRY_RUN" == "1" ]]; then
  echo ""
  if [[ "$GATE_FAILURES" -gt 0 ]]; then
    echo "=== DRY RUN: $GATE_FAILURES gate(s) FAILED — no sentinel written ==="
    exit 1
  fi
  if [[ "$PROVENANCE" == "published" ]]; then
    echo "=== DRY RUN: all gates passed — no sentinel written ==="
  else
    echo "=== DRY RUN: all gates passed (G2c skipped: dev build) — no sentinel written ==="
  fi
  exit 0
fi

echo ""
echo "=== All release gates PASSED — proceed with the package release ==="

# Write the sentinel npm-publish-guard.sh checks for: "<sha> <version> <epoch>".
# Only written here, after every gate above has exited 0 — never on failure
# (set -euo pipefail aborts the script before this point on any gate FAIL).
SENTINEL="/tmp/shipguard-release-gate-pass"
GATE_SHA="$(git rev-parse HEAD)"
GATE_EPOCH="$(date +%s)"
echo "$GATE_SHA $PKG_VERSION $GATE_EPOCH" > "$SENTINEL"
echo "Wrote release-gate sentinel: $SENTINEL"
