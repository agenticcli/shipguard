# ShipGuard Checklist by AgenticCLI: a security checklist for Claude

Ask Claude for a check before you push. Claude goes through a short checklist in the project you have open and lists what to fix, with the file, the line where there is one, and the reason.

The plugin is one skill with written instructions. It has no scripts, hooks, connectors or bundled programs. **Claude does the reading, so results can differ between runs. The plugin does not run the ShipGuard scanner, which is a separate program.**

## Example prompts

1. "Run a ShipGuard check on this project." You get the full checklist: findings to fix first, then warnings.
2. "Check for leaked keys before I push." You get the file and line of each key that was found, not the key itself.
3. "Do a ShipGuard check of my admin routes and Stripe webhook, and explain each finding." You get the routes without a login check and webhooks that do not verify the signature.

## What it checks

Fix before you push:

- committed `.env` files
- keys in your files: Stripe live secret and restricted keys, AWS access key ids, GitHub tokens, Anthropic and OpenAI project keys, Slack tokens and private key files
- `NEXT_PUBLIC_` names that contain `SECRET`, `PRIVATE` or `SERVICE_ROLE`, because their values reach browser code

Warnings to look at:

- admin and API routes without a login check
- Stripe webhooks that do not verify the signature
- database migrations that drop tables or columns, or delete all rows of a table

## What it does not check

It does not search git history, dependencies, other plugins or files that git ignores or treats as binary, and other kinds of keys can be missed. It reads the files as they are in the folder now, which can differ from what you push. It does not stop a push. A check with no findings does not mean your project has no security problems.

## What it reads, runs, sends and changes

- **Reads:** files in the project folder you have open. It leaves `.env` files closed; the key search can list a line number in one.
- **Runs:** for keys, `git ls-files`, `git grep` and `cut`, which only read and show file names and line numbers, not key values. To find routes, webhooks and migrations, Claude searches by file name and content, then reads the files.
- **Sends:** the plugin sends nothing and uses no network. What Claude reads is part of your conversation with Claude, as with any file it opens for you. If a file Claude reads, or a line its other searches show, holds a key, that key becomes part of it too.
- **Changes:** nothing by itself. For a key, Claude describes the edit and you make it. For a warning, Claude changes the code only if you pick it.

## Where it works

Anthropic's documentation says skills load in Claude Code and Cowork. The check needs your project folder open, and the key search needs git and a git repository.

## Troubleshooting

- **"Not a git repository":** open Claude in your project's folder. Without git, only the route, webhook and migration checks run.
- **Two runs differ:** Claude reads and judges each time. Ask it to look again at one finding or one folder.
- **A finding looks wrong:** ask Claude why it reported it, or [open an issue](https://github.com/agenticcli/shipguard/issues). Do not paste real keys.

## Support

Made by AgenticCLI. License: Apache-2.0, see `LICENSE`.

- Help: [agenticcli.dev/contact](https://agenticcli.dev/contact) or support@agenticcli.dev
- Report a security problem: [agenticcli.dev/security](https://agenticcli.dev/security)
- [Privacy policy](https://agenticcli.dev/privacy) and [terms](https://agenticcli.dev/terms)
