# ShipGuard placement kit

Copy-paste blocks for the three places ShipGuard needs to exist: your agent's instructions,
your Claude Code project config, and CI.

**The rule that makes the rest make sense:** a snippet TEACHES, a hook ENFORCES. Text in a
repo file is advice a model can talk itself out of. Agents have been observed using
`git commit --no-verify` across consecutive commits despite explicit deny rules. So put the
snippet in for understanding, and install the hook for enforcement:

```
shipguard setup                   # finds Claude Code, Codex, Cursor and git; writes the git hook and, for Claude Code, a hook that runs outside the model (editing the hook entry removes it)
shipguard hook --target ci        # server-side; with branch protection, nothing local can skip it
```

Without a terminal (an agent or a CI job), add `--yes` to each of these, or the command exits 2 with `CONFIRMATION_REQUIRED`.

---

## 1. `AGENTS.md` snippet

Paste this into your repo's `AGENTS.md`. Most coding agents read that file; **Claude Code
does not**, which is why section 2 exists as well. An `AGENTS.md`-only setup leaves those
callers uncovered.

```markdown
## Security scan: ShipGuard

Before you merge, push, or tell the user something is ready to ship, run:

    npx --no-install @agenticcli/shipguard scan --json --strict

(That is for a project that has ShipGuard as a devDependency, which is not on PATH. With a global
install, run `shipguard scan --json --strict` instead.)

Exit code 0 does NOT mean "safe". It means "the scan ran". Read the JSON:

- `verdict.value` is the verdict: `SAFE_TO_SHIP`, `REVIEW_BEFORE_SHIP`, or `DO_NOT_SHIP` (also available as `recommendation`).
- `degraded: true` means the scan could not check everything. The verdict is then always
  `DO_NOT_SHIP`, and `degradedReasons[].code` says why. Fix the cause; do not ship past it.
- With `--strict`, exit 1 means blocked: by a blocking finding OR by an unfinished scan.
- After a fix, run the scan again and repeat the `Verified by rescan` line to the user. Fix a warning marked `agentFixable` only when the user asks, by changing the code, never with an ignore.
- Do not add a `shipguard-ignore` comment to clear a critical finding. Ask the user.
- Do not run `shipguard scan --machine` or `shipguard agent-inventory` yourself. A person runs them in their own terminal.

Never report a scan as passing on the exit code alone. Never pass `--no-verify` to get
around a ShipGuard hook.

Run `shipguard schema --json` for the full contract: verdict values, exit-code meanings,
and this project's scan limits.
```

---

## 2. `CLAUDE.md` import line

Claude Code reads `CLAUDE.md`, not `AGENTS.md`. Add this one line so the same instructions
load for Claude Code sessions without maintaining two copies:

```markdown
@AGENTS.md
```

If you would rather not import the whole file, paste the section-1 block directly into
`CLAUDE.md` instead. Either way, remember section 2 only teaches. Run
`shipguard setup` to make it binding.

---

## 3. GitHub Actions verdict job

`shipguard setup --agent ci` writes a workflow like this one at
`.github/workflows/shipguard.yml` (it uses Node 22). Review it, or add the one below by hand:

```yaml
name: ShipGuard security scan

on:
  pull_request:
  push:
    branches: [main]

jobs:
  shipguard:
    name: ShipGuard verdict
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
        with:
          node-version: '20'
      - name: Run ShipGuard
        run: npx --yes @agenticcli/shipguard@0.16.4 scan --json --strict
```

Turn on branch protection for the **ShipGuard verdict** check. Without it the job is
advisory: a red check that nothing requires is a suggestion, not a gate.

---

## Which layer binds whom

| Layer | Binds humans | Binds agents | Skippable |
|---|---|---|---|
| `AGENTS.md` / `CLAUDE.md` snippet | teaches | teaches | entirely, it is text |
| git hook (`shipguard hook`) | yes | only well-behaved ones | `--no-verify` |
| Claude Code hook (`--target claude`) | n/a | yes, runs outside the model | by editing the settings file |
| CI job + branch protection (`--target ci`) | yes | yes | not from the machine |

Install all three where you can. ShipGuard never blocks on its own: that is the point of
the passive default. Installing a hook is the deliberate act that turns the hard stop on.
