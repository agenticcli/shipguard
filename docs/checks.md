# What ShipGuard checks

ShipGuard by AgenticCLI is the security scanner your coding agent runs before every push and merge. It is not a code reviewer and not a full SAST tool. It looks for a small set of failures that AI coding tools introduce often. Checks are plain pattern rules (no AI model), so the same project, ShipGuard version and rulebook version give the same findings every run, and a re-run lists what is still there.

Free runs the general rules on your machine with no account. Only a real leaked key or a committed `.env` file stops a push, and only once the hook is set up or you add `--strict`; a plain scan exits 0. `--strict` exits 1 for a blocking finding, an unfinished scan, or too many high findings together. Everything else is listed as a warning.

`shipguard scan` checks the code. `shipguard scan agents` checks the agent setup, and `shipguard scan full` checks both in one command.

| Group | What it does | Stops a push? |
|-------|--------------|---------------|
| Keys and secrets | 13 Free key rules: keys such as Stripe, AWS, OpenAI, Anthropic, GitHub, Google, npm, DigitalOcean, Shopify and PyPI, private key blocks, database URLs with a password, a `.env` file tracked in git, and secrets in `NEXT_PUBLIC_` variables | Yes |
| Samples | A default password on a database container name, a placeholder database URL in docs, sample credentials and key blocks in test, spec, fixtures and cert folders, random-looking values and passwords in `.env.example`, `.env.sample` and `.env.template`, a committed `.env` where every value is a placeholder or a plain default | No, listed as a warning. A real-format key stops in all of these places, and a real password on a real host stops in every file. |
| Routes, payments, migrations, deploy settings | Admin and API routes with no login check, Stripe and Razorpay webhooks that do not verify the signature, destructive SQL in migrations, risky deploy settings | No, listed as warnings |
| Agent setup | Each area is rated out of 10 by how many of its checks your setup follows. Free rates 5 areas: agent permissions, MCP security, hooks, keys within reach and environment variables. There is no single overall number. | No, listed as a fact |

A clean result says which checks ran and how many rules passed, for example `13 rules passed; webhook and route checks found nothing`. It is never printed when there is a finding or a check did not run. After every scan, `Verified by rescan: N of N fixed, M new, K ignored` shows what changed since the last scan, and a line says when new checks were added since your last scan. Findings are printed with a severity (info, low, medium, high, critical), the file and line, and a suggested fix. Secret values are shortened in all output.

## Pro

Pro includes everything in Free. New rules arrive without a CLI upgrade. Pro adds:

- the full rulebook, with 1,000 rulebook scans a month (each run that downloads the full rulebook uses one; a Free run never does);
- six more agent areas, so the agent setup is rated on 11: sandbox, network and outside writes, sub-agents, plugins and skills, known flaws and changes since approval (the change line compares with the last scan on your machine and in the hook; a fresh CI checkout has nothing to compare with);
- names for what the weekly look-back (`--week`) only counts in Free;
- known-flaw checks for a pinned Next.js version and for the MCP packages your agent uses.

Pro adds nothing extra for keys and secrets, and nothing extra for auth, payment, database or deploy code today.

## Rule matching

Rules are matched with RE2JS, a linear-time engine, so a bad pattern cannot hang a scan.

## Rulebook scans

On a Pro plan, after `shipguard login`, `shipguard scan --pro` downloads the current rulebook, then checks your code on your machine. Rules come down; your code never goes up. See the [FAQ](faq.md) for plan limits.

## Full list

The complete rule list, with IDs, is on the [ShipGuard docs](https://agenticcli.dev/l/gh-readme-docs).
