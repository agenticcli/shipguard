# Getting started with ShipGuard

ShipGuard by AgenticCLI is the security scanner your coding agent runs before every push and merge. This page gets you from zero to a first scan. For the full guide, see the [ShipGuard docs](https://agenticcli.dev/l/gh-readme-docs).

## 1. Run a scan (no install, no account)

```bash
npx @agenticcli/shipguard scan full
```

Run it from the root of your project. You need Node.js 20 or newer. `scan full` checks your code and your agent setup in one command, on your machine. It prints the findings, a summary line (`Blocks a push: none`, or what blocks it) and each agent area rated out of 10. `scan` alone checks the code; `scan agents` checks the agent setup.

## 2. Read the result

The summary line says what would block a push. In `shipguard scan --json` the same result is in `verdict.value`:

| Verdict | What it means |
|---------|---------------|
| `SAFE_TO_SHIP` | The scan finished and found nothing that blocks. |
| `REVIEW_BEFORE_SHIP` | The scan found things worth a look before you ship. |
| `DO_NOT_SHIP` | The scan found blocking issues, or it could not finish. |

Read the verdict from `verdict.value` (also available as `recommendation`) in `shipguard scan --json`. By default the exit code is `0` whenever the scan completes, so a script that only checks the exit code will not see a bad verdict. See [exit codes](exit-codes.md).

## 3. Install it (optional)

```bash
npm install -g @agenticcli/shipguard
shipguard scan
```

`npm install` without `-g` does not put `shipguard` on your PATH. Use `npx @agenticcli/shipguard` or the global install.

## 4. Make it stop a bad push

ShipGuard informs; you choose whether it blocks. Add `--strict` to make it exit `1` for a real leaked key, a committed `.env` file or an unfinished scan:

```bash
shipguard scan --strict
```

Or let ShipGuard set up the gate for your agent. One command finds Claude Code, Codex, Cursor, git and CI:

```bash
npx @agenticcli/shipguard setup
```

Claude Code gets a hook plus a CLAUDE.md block. Codex and Cursor get an AGENTS.md note plus the git hook. To preview, or to set up one thing only:

```bash
shipguard setup --dry-run         # see every file it would write; nothing is written
shipguard setup --agent claude    # Claude Code hook + CLAUDE.md block
shipguard setup --agent codex     # AGENTS.md note + git hook (--agent cursor for Cursor)
shipguard setup --agent ci        # GitHub Actions workflow
shipguard uninstall               # take it out again
```

Without a terminal (an agent or a CI job), these commands exit 2 with `CONFIRMATION_REQUIRED` unless you add `--yes`, for example `shipguard setup --agent claude --yes`.

What each option can and cannot stop is in [CI and agent setup](ci-setup.md#setup-and-uninstall).

## 5. Fix findings

Each finding has a title, the file and line, an explanation and a suggested fix. After a fix, scan again. The line `Verified by rescan: N of N fixed, M new, K ignored` shows what changed since the last scan. To compare with a saved point instead, run `shipguard scan --write-baseline <file>` on main and `shipguard scan --baseline <file>` on a pull request.

To skip a finding on purpose, add an inline comment: `// shipguard-ignore: <ruleId> -- <reason>`. A critical finding can only be ignored by a person at a terminal with `shipguard ignore`. A comment or a policy entry written by an agent does not clear it. To set project rules, run `shipguard init` to create a policy file.

## Next

- [What ShipGuard checks](checks.md)
- [FAQ](faq.md)
- [Privacy](privacy.md)
