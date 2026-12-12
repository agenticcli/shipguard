# Releasing @agenticcli/shipguard

Release tags (`vX.Y.Z`) are protected: they cannot be deleted or moved. A tag on a commit that cannot pass the
release gate would burn that version for good. So the gate runs first, and only a workflow creates the tag.

**Humans and sessions never push a release tag by hand.** Not with `git tag`, not with the API, not from the web UI.

## Steps

1. Land the version bump on `main` through a PR: `packages/cli/package.json`, the top `CHANGELOG.md` entry (with a real
   date), `CITATION.cff`, the OpenVEX purl and the pinned versions. `bash scripts/release-facts.sh sync --tag vX.Y.Z`
   rewrites them.
2. **Preflight.** The `Release preflight` workflow runs by itself on every push to `main` that changes
   `packages/cli/package.json`. To run it by hand: `gh workflow run release-preflight.yml --ref main`. It runs the same
   steps as the release build (install, build, lint, test, `scripts/release-gate.sh` G1-G14 in real mode, pack),
   from one shared composite action (`.github/actions/release-build`), and it never publishes. Fix any failure with a
   normal PR, then preflight again.
3. **Tag.** `gh workflow run release-tag.yml --ref main -f version=X.Y.Z -f tarball_sha256=<approved sha256>`.
   The `Release tag` workflow refuses unless `main` HEAD has a green preflight for its exact SHA and `package.json`
   says `X.Y.Z`. Then it creates the annotated tag and starts `release.yml` on it. **Merge freeze:** from the release
   PR merge (the rc cut) until the tag exists, nothing merges to `main`. The tag step runs
   `scripts/check-preflight.sh --require-main-head --expect-sha256 <approved sha256>`: it refuses if main HEAD is not the SHA
   the green preflight checked, and it downloads the preflight's tarball (artifact `release-preflight-tarball`, kept
   30 days), hashes it, and refuses unless that sha256 equals the approved sha256.
4. **Release.** `release.yml` first checks again that the tagged SHA has a green preflight (it fails before anything
   else if not), then builds with the same shared action, publishes to npm with provenance (trusted publishing, no
   token) and creates the GitHub Release. It needs the `npm-publish` environment approval. It publishes only the
   tarball whose sha256 equals the approved sha256 given to the tag step; a different tarball, or an empty or malformed
   value, stops the release before anything is published (fail closed).

## Public main, branches and pins

- A PR to `main` that touches `plugins/**`, `.claude-plugin/**`, `.cursor-plugin/**`, the root `README.md` or a version
  pin line fails the CI job `Public main guard`, unless it is the release PR (head `next/<version>`, bumps the version
  to `<version>`; it may not move a plugin pin) or the pins PR (head `pins/<version>`, only pin lines change, npm has
  `<version>`). Work on those files collects on `next/<version>`; PRs into it follow the stop rules (no version bump,
  no plugin pin moves). CI runs the base branch's copy of `scripts/check-public-main.mjs`.
- Plugin pins are the hook `PIN`, the `SKILL.md` and README pins, and the constant in
  `packages/cli/tests/plugins/agent-plugins.test.ts`. They move only in the pins PR, after `npm view` shows the version
  and the clean install passed. `release-gate.sh` G14 fails when they disagree or npm lacks the version.

## One-time check: local `npm pack` equals the hosted preflight tarball

`scripts/rc-qa.sh` makes the rc with a local `npm pack`; the hosted preflight packs with `pnpm pack`. Before the first
release that relies on it, run the preflight on the tag's commit and compare (replace `RUN_ID` and use the tag's tree):

```
gh run download RUN_ID --repo agenticcli/shipguard --name release-preflight-tarball --dir /tmp/hosted
bash scripts/rc-qa.sh --out /tmp/arm | tail -1
sha256sum /tmp/hosted/*.tgz /tmp/arm/*.tgz
```

Both sha256 values must be equal. If they differ, the rc is the hosted tarball (the approval names its sha256) and QA runs on
that file.

## Why it is built this way

- One definition of the gate (`.github/actions/release-build`) is called by both `release-preflight.yml` and
  `release.yml`, so what passes before the tag is exactly what runs at release time.
- The proof is a successful `release-preflight.yml` run whose `head_sha` is the commit being tagged
  (`scripts/check-preflight.sh`, covered by `packages/cli/tests/release/preflight.test.ts`). The preflight always tests
  the commit it runs on; it cannot vouch for another SHA.
- `release-tag.yml` starts `release.yml` itself: a tag created with the workflow token does not fire the tag push event.
- A rehearsal that skips a real check is a bug. `RELEASE_GATE_DRY_RUN=1` exists for local rehearsals only; it is never
  set in these workflows.

## Settings these workflows rely on

- The tag ruleset `release tags are immutable` blocks delete, move and update of `v*` tags. It must not add a
  `creation` rule that excludes the GitHub Actions app, or `release-tag.yml` cannot create tags.
- The `npm-publish` environment and the npm trusted publisher (workflow `release.yml`) are unchanged.
