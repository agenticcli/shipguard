# ShipGuard by AgenticCLI: skill for Claude

This skill teaches your coding agent to run [ShipGuard by AgenticCLI](https://github.com/agenticcli/shipguard), an open source CLI under Apache-2.0, before every `git push`, `git merge` and `gh pr merge`. The agent reads the findings, fixes the blocking ones, commits, and runs the check again. The scan runs on your machine. Your code is not uploaded.

The skill is instructions only. It has no hooks and no scripts, so it asks the agent to run the check and cannot force it. If you want a push stopped even when nobody remembers, add the hard pre-push hook. The agent offers it after the first scan, or you run it yourself:

```
npx --yes @agenticcli/shipguard@0.13.3 setup --agent claude
```

The hook is also published as a Claude Code plugin in the AgenticCLI marketplace. Install it with these lines:

```
claude plugin marketplace add agenticcli/shipguard
claude plugin install agenticcli-shipguard@agenticcli
```

Install this skill on its own from the same marketplace:

```
/plugin install shipguard-by-agenticcli --marketplace agenticcli/shipguard
```

## What it checks

- leaked API keys and secrets: a real key stops the push
- warnings, listed and not enforced: routes and admin pages without a login check, destructive database migrations, Stripe webhooks that do not verify signatures, risky deploy settings

## What it runs

The skill tells the agent to run one pinned command, `npx --yes @agenticcli/shipguard@0.13.3 gate --host claude`, from your project folder. That downloads the pinned package from the npm registry once. It never runs a ShipGuard program from your project folder.

## Privacy

- The scan runs on your machine. Code, file paths and file contents are never sent.
- ShipGuard sends small pseudonymous product usage telemetry to agenticcli.dev. It has no code, paths, repo names or identity. Turn it off with `shipguard telemetry disable`, `SHIPGUARD_TELEMETRY=0` or `DO_NOT_TRACK=1`.
- Network hosts: agenticcli.dev, and the npm registry when the pinned package is fetched.
- Details: [privacy policy](https://agenticcli.dev/privacy) and [terms](https://agenticcli.dev/terms).

## Links

- Product and docs: [agenticcli.dev/shipguard](https://agenticcli.dev/shipguard)
- Support: [agenticcli.dev/contact](https://agenticcli.dev/contact)
- Source and issues: [github.com/agenticcli/shipguard](https://github.com/agenticcli/shipguard)
- License: Apache-2.0, see `LICENSE`.
