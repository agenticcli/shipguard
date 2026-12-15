# ShipGuard by AgenticCLI

**The security scanner your coding agent runs before every push and merge. On your machine. Flat price, no seats.**

Same findings every run. Check code against a rulebook before you ship.

[![npm version](https://img.shields.io/npm/v/@agenticcli/shipguard)](https://www.npmjs.com/package/@agenticcli/shipguard)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node.js 20+](https://img.shields.io/node/v/@agenticcli/shipguard)](https://www.npmjs.com/package/@agenticcli/shipguard)
[![CI](https://github.com/agenticcli/shipguard/actions/workflows/ci.yml/badge.svg)](https://github.com/agenticcli/shipguard/actions/workflows/ci.yml)

Your agent already shipped it. Did it just re-break it? Long agent sessions quietly regress the app that makes you money. ShipGuard is a security scanner your coding agent runs before every push and merge. With the hook set up (or `--strict`), a real leaked key or a committed `.env` file stops the push. Warnings about routes, payment webhooks, database migrations and deploy settings are listed, not enforced. A second check rates the setup your coding agent runs with, area by area. It runs on your machine. Same code, same ShipGuard version and same rulebook version give the same findings every run, and a rescan shows what is fixed. Rules come down; your code never goes up. Learn more on the [ShipGuard product page](https://agenticcli.dev/l/gh-readme-shipguard).

**Who it is for:** SaaS founders with paying customers, shipping with Claude Code, Codex and Cursor, without a security team.

**Open source CLI. Your code never leaves your machine.** ShipGuard never sends code, file paths or file contents. It sends product usage telemetry to help us understand how people use it and make the next release better. You can switch it off any time: `shipguard telemetry disable` or `DO_NOT_TRACK=1`. [What is sent](docs/privacy.md)

## Quickstart

```bash
npx @agenticcli/shipguard scan full
```

No install and no account. `scan full` checks your code and your agent setup in one command. You get the findings, a summary line that says `Blocks a push: none` or what blocks it, and each agent area rated out of 10. With `--json`, read `verdict.value`. There is no single overall number. A scan exits 0 unless you add `--strict`.

```bash
npx @agenticcli/shipguard scan          # the code check only (same as scan code)
npx @agenticcli/shipguard scan agents   # the agent setup check only
```

```bash
npm install -g @agenticcli/shipguard   # optional: install globally
shipguard scan --json                  # machine-readable output for agents and scripts
shipguard scan --strict                # exit 1 on a real leaked key, a committed .env file or an unfinished scan
shipguard scan --write-baseline <file> # save what a scan found
shipguard scan --baseline <file>       # show what is fixed, new or ignored since that file
shipguard hook --target ci             # write a GitHub Actions workflow (add --yes when no terminal can ask)
```

## Set it up for your agent

One command. It finds Claude Code, Codex, Cursor, git and CI in your project:

```bash
npx @agenticcli/shipguard setup
```

Claude Code gets a project hook plus a short block in CLAUDE.md. Codex and Cursor get a note in AGENTS.md plus the git hook; that note is advice to the agent, the git hook is what runs. To set up one thing only, or to preview:

```bash
shipguard setup --dry-run              # list every file it would write; writes nothing
shipguard setup --agent claude         # Claude Code only
shipguard setup --agent codex          # Codex: AGENTS.md note + git hook (Cursor: --agent cursor)
shipguard setup --agent ci             # a GitHub Actions workflow
shipguard uninstall                    # remove what setup wrote, and name what stays
```

Setup lists every file before it writes and asks you to confirm. Without a terminal (an agent or a CI job), `shipguard setup` and `shipguard hook` exit 2 with `CONFIRMATION_REQUIRED` unless you add `--yes`, for example `shipguard setup --agent claude --yes`. What each layer can and cannot stop is in [CI and agent setup](docs/ci-setup.md#setup-and-uninstall). `shipguard uninstall` removes only what setup wrote and you have not edited, and prints what it left behind.

## Example output

A real, unedited run of `shipguard scan full` (Free, signed out, home folder not read) on a demo project:

```text
ShipGuard - scan full   Free plan - signed out
repo1 - 84 files - 14 Dec
# no issue  H M L not followed  - not checked  **. sure (~ not yet measured)
+- 1 - CODE  5 areas - general rules -------------------------------------------------------------+
| Keys and secrets         -     ***~ high   ##### ##### #####                  0 found           |
| Auth and routes          -     **.~ medium ##                                 0 found           |
| Payments and webhooks    -     *..~ low    #L-                                1 low             |
| Database                 -     **.~ medium ##### ##-                          0 found           |
| Deploy and config        -     **.~ medium #---- ----- ---##                  0 found           |
+-------------------------------------------------------------------------------------------------+
+- 2 - AGENT SETUP  5 of 11 areas ----------------------------------------------------------------+
| No coding agent setup found in this project.                                                    |
+-------------------------------------------------------------------------------------------------+
+- 3 - PACKAGES  known flaws in pinned versions --------------------------------------------------+
| Package flaw checks come with Pro.                                                              |
| The general rules have no known-flaw checks for packages.                                       |
+-------------------------------------------------------------------------------------------------+

Top findings   1 of 1 - all in .shipguard/reports/latest.md and .shipguard/agents-report.json
LOW  *..~ low    app/api/webhooks/route.ts:24  No duplicate-delivery check on the webhook

Verified by rescan: 0 of 0 fixed, 0 new, 0 ignored (first run, nothing to compare)
Home folder not read: you answered no. Only the project part is shown. Not checked: home folder
  settings, home key files, doors between agents.

Summary  1 finding  1 low  -  Blocks a push: none  -  next: review the report
Free plan, signed out - sign in: shipguard login - see what Pro adds: shipguard upgrade
```

Secret values are masked in the output. Same findings every run at the same rulebook version; a newer rulebook can add or remove findings. After a fix, scan again: the line `Verified by rescan: N of N fixed, M new, K ignored` shows what changed since the last scan. Add `--json` for the same result as data: read the verdict from `verdict.value` (also available as `recommendation`).

## Contents

- [Getting started](docs/getting-started.md)
- [What it checks](docs/checks.md)
- [CI and agent setup](docs/ci-setup.md) (GitHub Actions, GitLab, Claude Code, Codex, Cursor)
- [Exit codes and JSON output](docs/exit-codes.md)
- [Privacy](docs/privacy.md)
- [FAQ](docs/faq.md)
- [Support](SUPPORT.md), [Contributing](CONTRIBUTING.md), [Security policy](SECURITY.md)
- [llms.txt](packages/cli/docs/llms.txt) (a plain-text summary for AI tools)
- [Changelog](packages/cli/CHANGELOG.md)

## What it checks

Free runs the general rules on your machine and stays quiet on good code:

- **Leaked keys and secrets** (a real one stops the push once the hook is set up, or with `--strict`; a plain scan exits 0): keys such as Stripe, AWS, OpenAI, Anthropic, GitHub, Google, npm, DigitalOcean, Shopify and PyPI, private key blocks, database URLs with passwords, committed `.env` files and secrets exposed through `NEXT_PUBLIC_` variables. A key that fails its format check does not stop a push. A real password on a real host stops in every file, README and notebooks included.
- **Samples that are listed as warnings** (file and line, they do not stop a push): a default password on a database container name in a compose or env file (`user:user@db`); a placeholder database URL in docs (`user:pass@host`, or an example or local host); sample credentials and private key blocks under test, spec, fixtures and cert folders; unprefixed random-looking values in `.env.example`; a committed `.env` where every value is a placeholder or a plain default (`changethis`, `postgres`, `admin`); a random-looking password in `.env.example`, `.env.sample` or `.env.template`. A real-format key stops in all of these places.
- **Warnings** (listed, they do not stop a push): admin and API routes that skip a login check, Stripe and Razorpay webhooks without a signature check, destructive SQL in migrations, and risky deploy settings.
- **Agent setup checks** (rated per area): `scan agents` (or `scan full`) rates each area out of 10 by how many of its checks your setup follows. Free rates 5 areas: agent permissions, MCP security, hooks, keys within reach and environment variables. With Pro it rates 11. Each finding shows how sure the check is. Agent findings are listed and never stop a push.
- **Agent settings on this machine** (optional, off until you say yes): `shipguard scan --machine` asks once, in a terminal, then reads a short fixed list of agent settings files in your home folder (Claude Code, Codex, Cursor and MCP server settings). The question is asked only at a terminal when no coding agent runs the scan, and never in safe mode; if an agent runs `--machine`, nothing is asked and a person has to run `shipguard scan --machine` themselves in their own terminal to allow it. `shipguard agent-inventory` follows the same rule. Nothing is uploaded, and values are never shown, only the file and the setting name. The results are shown on screen and in the `--json` output; saved reports keep only counts. The warnings are listed apart and never change the result. `shipguard scan --no-machine` turns it off again.
- **What passed**: a clean result says which checks ran and how many rules passed, for example `checked: keys, env files, webhooks, routes` and `13 rules passed; webhook and route checks found nothing`. It is never printed when there is a finding or a check did not run.
- **What changed since the last scan**: `Verified by rescan: N of N fixed, M new, K ignored` is printed after every scan. `shipguard scan --write-baseline <file>` saves what a scan found and `shipguard scan --baseline <file>` compares a scan with that file, so a pull request can report what is fixed since main. The scan keeps fingerprints only (rule id, file and a hash) in `.shipguard/tracked.json`. After a scan the screen also says when new checks were added since your last scan. In the `--json` result, `agentFixable` marks a warning your agent can fix by changing the code, with a `fix_warning` step in `nextSteps`; it never changes the verdict or the exit code.

Pro adds the full rulebook, 1,000 rulebook scans a month and six more agent areas: sandbox, network and outside writes, sub-agents, plugins and skills, known flaws and changes since approval. It also names what the weekly look-back (`--week`) only counts in Free, and flags a known flaw in your pinned Next.js version and in the MCP packages your agent uses. Pro includes everything in Free. New rules arrive without a CLI upgrade.

ShipGuard is a focused security scanner, not a full SAST tool and not a code reviewer. Its checks are plain pattern rules (no AI model involved), so results are repeatable. It also runs in CI.

## Use it in CI

Add this step to a GitHub Actions job. It scans the whole checkout and fails the job when ShipGuard blocks:

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 20
- run: npx --yes @agenticcli/shipguard@0.16.4 scan --json --strict
```

`shipguard hook --target ci` writes a similar workflow (it uses Node 22). `shipguard setup` also installs the git hook and the Claude Code hook. Setup for GitLab, Claude Code, Codex and Cursor is in [CI and agent setup](docs/ci-setup.md).

## Use with pre-commit

Add ShipGuard to `.pre-commit-config.yaml` (needs Node.js 20 or newer on your PATH):

```yaml
repos:
  - repo: https://github.com/agenticcli/shipguard
    rev: main   # pin to a commit or tag you trust
    hooks:
      - id: shipguard
```

The hook runs `npx -y @agenticcli/shipguard@0.16.4 scan --strict` on the whole project and fails the commit when ShipGuard blocks. Test it with `pre-commit run shipguard --all-files`. See [pre-commit hooks](https://pre-commit.com/#new-hooks).

## FAQ

**What is ShipGuard?** A command-line security scanner that your coding agent runs before every push and merge (it also runs in CI). With the hook set up (or `--strict`), a real leaked key or a committed `.env` file stops the push; the agent fixes it and re-runs. Other findings are reported as warnings. A second check rates the agent setup, area by area.

**Is it a security scanner or a code reviewer?** A security scanner, not a code reviewer. It is a fixed set of plain pattern rules that run locally and give the same findings every run for the same code, ShipGuard version and rulebook version. It does not use an AI model and it does not read your code for design problems.

**Does my agent fix things for me?** Your agent runs `shipguard scan --json --strict`, reads `agentAction` and the exit code, fixes real keys and reports the rest to you. A warning marked `agentFixable` is fixed only when you ask, by changing the code, never by adding an ignore. The re-run lists what is still there, and the `Verified by rescan` line shows what is fixed, new or ignored since the last scan. ShipGuard does not prove a fix: a finding that is gone is not a review of the code.

**Does my code leave my machine?** No. Rules come down; your code never goes up. See [Privacy](#privacy).

**Do I need an account?** No. Local scans with the general rules need no account and are free and unlimited. Pro adds the full rulebook and 1,000 rulebook scans a month; what Pro includes is on the [pricing page](https://agenticcli.dev/l/gh-readme-pricing).

**Which AI coding tools does it work with?** It is a normal command, so it works with Claude Code, Codex and Cursor, and in any CI. See [CI and agent setup](docs/ci-setup.md).

**Why did my CI job pass when ShipGuard found problems?** Without `--strict` the exit code is `0` whenever the scan completes. Use `--strict`, or read `verdict.value` (also available as `recommendation`) in the JSON. See [exit codes](docs/exit-codes.md).

More answers: [docs/faq.md](docs/faq.md). Questions and ideas: [GitHub Discussions](https://github.com/agenticcli/shipguard/discussions).

## Plans

Local scans are free and unlimited, with no account, and `--strict` needs no account. Pro (sign in with `shipguard login`, then `shipguard scan --pro`) adds the full current rulebook and 1,000 rulebook scans a month. Each run that downloads the full rulebook uses one rulebook scan; a Free run never does. What Pro includes, and what it costs, is shown by `shipguard status` and on the [plans and pricing](https://agenticcli.dev/l/gh-readme-pricing) page.

## Privacy

ShipGuard checks your code on your machine. A Free scan uses the general rules bundled in the CLI. A rulebook scan (after `shipguard login`) first downloads the full current rulebook, then checks your code the same way, on your machine. Rules come down; your code never goes up: file contents, paths and secrets are never uploaded. The only data sent is small product usage telemetry, plus two small requests that carry no code: a signed-out terminal scan may ask once a week for the public rule counts of your detected stack names (nothing else), and `shipguard status` reads your account and plan. Hooks, CI, `--quiet` and safe mode (`--safe-mode`) make no offer request. The full list of calls, with file names, is in [REBUILD.md](REBUILD.md). Published builds send a small pseudonymous message after a scan, once on first run, and after `shipguard login`. The first-run and login messages carry 7 keys: `schema`, `event`, `eventId`, `installId` (random), `cliVersion`, `provenance` and `ci`. The scan message carries 12: `schema`, `eventId`, `installId`, `cliVersion`, `provenance`, `verdict`, `durationBucket`, `ci`, `agent` (which coding agent ran it, as a label), `interactive`, `output` and `gateKind` (`claude`, `git`, `ci` or `none`: which gate ran the scan). An optional `traffic` label is added only if you set `SHIPGUARD_TRAFFIC`. Turn all telemetry off with `shipguard telemetry disable`, `SHIPGUARD_TELEMETRY=0`, `DO_NOT_TRACK=1` or `telemetry: { enabled: false }` in your policy file. Details: [docs/privacy.md](docs/privacy.md).

---

Rebuild the published package from its tag, and see every network call with file names: [REBUILD.md](REBUILD.md).

## Exit codes

ShipGuard is triggered by an agent, a script, or a human. The exit code is
**verdict-neutral by default**: ShipGuard *informs*, you choose whether to
hard-gate on it. The verdict always lives in the JSON `verdict.value` field (also available as
`recommendation`; plus `degraded`/`degradedReasons` for a partial scan). Never infer it from
the exit code alone.

| Code | Meaning |
|------|---------|
| `0` | Scan completed. Verdict is in the JSON `verdict.value` field (also `recommendation`). Returned even if findings are blocking, and even if the scan is degraded/partial. Not "safe": with blocking findings and no `--strict`, the output ends with `exit 0 = scan finished, not safe. Add --strict to fail on blocking findings.` (`--json`: `exitMeaning`). |
| `1` | Blocked, **only** with `--strict`: a blocking finding, a scan that did not finish (`degraded`), or a `DO_NOT_SHIP` verdict (the opt-in hard gate). |
| `2` | Config error, strictly (bad policy file, bad flags, non-project directory). Never reused for a degraded-but-completed scan. |
| `3` | Runtime error: the scan could not meaningfully run at all. |

Want a hard CI gate? Use `shipguard scan --strict` (exit 1 on blocking findings).
Want to just read the verdict? Use `shipguard scan --json` and check `verdict.value`. The exit code is always 0 unless you passed `--strict`, or hit a config/runtime error.

---

## License

[Apache License 2.0](LICENSE). Use it, change it and share it, including commercially. See [NOTICE](NOTICE). The ShipGuard and AgenticCLI names and logos are not part of the license: see [TRADEMARKS.md](TRADEMARKS.md). Contributions are welcome under the terms in [CONTRIBUTING.md](CONTRIBUTING.md). Plans are on the [pricing page](https://agenticcli.dev/l/gh-readme-pricing).

---

## Links

- Product page: [ShipGuard product page](https://agenticcli.dev/l/gh-readme-shipguard)
- Company site: [AgenticCLI](https://agenticcli.dev/l/gh-readme-home)
- Docs: [agenticcli.dev/shipguard/docs](https://agenticcli.dev/l/gh-readme-docs)
- Pricing: [agenticcli.dev/pricing](https://agenticcli.dev/l/gh-readme-pricing)
- npm: [@agenticcli/shipguard](https://www.npmjs.com/package/@agenticcli/shipguard)
- Issues: [github.com/agenticcli/shipguard/issues](https://github.com/agenticcli/shipguard/issues)
- Questions and ideas: [GitHub Discussions](https://github.com/agenticcli/shipguard/discussions)
- Help, billing, bugs and security reports: support@agenticcli.dev
- General and press: contact@agenticcli.dev
