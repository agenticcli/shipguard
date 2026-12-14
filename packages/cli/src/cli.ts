#!/usr/bin/env node
import { Command, CommanderError } from 'commander'
import { goLink } from './core/links.js'
import { initCommand } from './commands/init.js'
import { scanCommand } from './commands/scan.js'
import { loginCommand } from './commands/login.js'
import { logoutCommand } from './commands/logout.js'
import { statusCommand } from './commands/status.js'
import { gateCommand } from './commands/gate.js'
import { ignoreCommand } from './commands/ignore.js'
import { upgradeCommand } from './commands/upgrade.js'
import { historyCommand } from './commands/history.js'
import { hookCommand } from './commands/hook.js'
import { setupCommand } from './commands/setup.js'
import { agentsCommand } from './commands/agents.js'
import { uninstallCommand } from './commands/uninstall.js'
import { schemaCommand } from './commands/schema.js'
import { feedbackCommand, rateCommand } from './commands/feedback.js'
import { telemetryCommand } from './commands/telemetry.js'
import { CLI_VERSION, setGateKind } from './core/telemetry.js'
import { installFirstRunPing } from './core/first-run-ping.js'
import { announceSafeMode } from './core/telemetry-config.js'
import { installStreamErrorHandlers, exitWhenDrained, emitError } from './utils/exit.js'
import { installCiStderrPrefix } from './utils/ci-prefix.js'
import { buildErrorEnvelope, CORE_LINE } from './core/outcome.js'
import { NEW_COMMAND_NAMES } from './core/command-names.js'
import { planModules, registerModuleCommands } from './modules/index.js'
import {
  handleUncaughtException,
  handleUnhandledRejection,
  handleSignal,
} from './handlers.js'

// Re-export handlers so tests that import cli.ts can reach them without
// triggering program.parseAsync. (The preferred import path is './handlers.js'.)
export { handleUncaughtException, handleUnhandledRejection, handleSignal }

// ---------------------------------------------------------------------------
// Register global error handlers — must run before program.parseAsync.
//
// NOTE: A true heap-OOM is not catchable; it is PREVENTED by the per-file size
// cap in utils/fs.ts. These handlers cover all other uncaught errors.
// ---------------------------------------------------------------------------

process.on('uncaughtException', handleUncaughtException)
process.on('unhandledRejection', handleUnhandledRejection)
process.on('SIGINT', handleSignal)
process.on('SIGTERM', handleSignal)

// A reader that closes the pipe early (`| head -c 100`) raises EPIPE on stdout/stderr. Install the
// stream error handlers NOW, before any output and before parseAsync (the JSON is written and then
// the scan still awaits telemetry), so EPIPE never reaches handleUncaughtException (exit 3) and the
// scan's computed exit code is kept. See utils/exit.ts.
installStreamErrorHandlers()

// ---------------------------------------------------------------------------
// Program setup
// ---------------------------------------------------------------------------

// __SHIPGUARD_VERSION__ is injected by tsup `define` from package.json at build
// time. At runtime in vitest (no tsup define), the identifier is undeclared —
// but `typeof` is ReferenceError-safe and returns 'undefined', so we fall back
// to npm_package_version or a dev sentinel. This ensures a single source of
// truth (package.json) and never crashes in tests.
declare const __SHIPGUARD_VERSION__: string | undefined

const ISSUES_URL = 'https://github.com/agenticcli/shipguard/issues'

const program = new Command()

// Intercept `?` before Commander sees it — `?` is not a valid command name token
// in Commander, so we normalise it to `help` here.
const rawArgs = process.argv.slice(2)
if (rawArgs[0] === '?') {
  process.argv = [process.argv[0], process.argv[1], 'help']
}

// `shipguard scan agents approve` is the approve command of the agents view (never a folder named "approve").
if (rawArgs[0] === 'scan' && rawArgs[1] === 'agents' && rawArgs[2] === 'approve') {
  process.argv = [process.argv[0], process.argv[1], 'agents', 'approve', ...rawArgs.slice(3)]
}

program
  .name('shipguard')
  .description(`${CORE_LINE}. The security scanner your coding agent runs before every push and merge.`)
  .version(
    typeof __SHIPGUARD_VERSION__ !== 'undefined'
      ? __SHIPGUARD_VERSION__
      : (process.env.npm_package_version ?? '0.0.0-dev')
  )
  // Override default help to show branded quickstart screen
  .helpCommand(false)  // suppress built-in help subcommand; we add our own
  .addHelpText('after', `
Exit codes:
  0  scan completed (not "safe": read the verdict; the JSON \`verdict.value\` field has it)
  1  blocked only with --strict (a blocking finding, an unfinished scan, or DO_NOT_SHIP)
  2  config error (bad flags, bad policy file, not a project folder)
  3  runtime error (the scan could not run, or --pro could not fetch its rules)

Learn more:
  Docs     ${goLink('docs')}
  Site     ${goLink('site')}
  Pricing  ${goLink('pricing')}
  Issues   ${ISSUES_URL}`)

// First command on an install: one `cli_first_run` event (opt-outs, CI and dev-build rules live in
// sendLifecycleEvent; it never throws and is bounded). Skipped for `telemetry` so a user can opt out first.
// Safe mode: the global flag is registered here so commander accepts it; the decision itself lives in
// core/telemetry-config.ts (isSafeMode). announceSafeMode prints SAFE_MODE_LINE as the FIRST stderr line.
program.option('--safe-mode', 'No usage pings and no writes outside the project except the sign-in token')
program.hook('preAction', () => {
  announceSafeMode()
})
program.hook('preAction', () => {
  // Which gate runs this process. Only the three known values count; the setter ignores
  // anything else, so the kind stays "none".
  const kind = process.env.SHIPGUARD_GATE_KIND
  if (kind) setGateKind(kind)
})
installFirstRunPing(program)

// Use exitOverride so that Commander errors throw instead of calling process.exit.
// This lets us intercept unknown-command errors and emit a friendly message with
// exit code 2 (config/usage error) rather than silently exiting 0.
program.exitOverride()
// Commander's own error line is replaced by the one error template (see the catch below): exactly one message.
program.configureOutput({ outputError: () => {} })

// Attach a subcommand AND propagate exitOverride to it.
//
// RCA: exitOverride() on the ROOT program is NOT inherited by child Command
// objects. So on `shipguard scan --badopt`, the `scan` subcommand handled the
// unknown-option error itself via Commander's default action — calling
// process.exit(1) (BLOCKED) BEFORE the error could propagate to the root catch
// that maps Commander errors to exit 2 (CONFIG_ERROR). Result: usage typos on
// subcommands exited 1 instead of 2, silently miscoded as "blocked" for any CI
// keying on the exit-code contract.
//
// Fix: call .exitOverride() on every subcommand too, so an unknown option throws
// a CommanderError (code 'commander.unknownOption') that bubbles to the root
// parseAsync catch and is mapped to exit 2. The root's own exitOverride still
// covers root-level option errors. Applied via this helper so a future-added
// subcommand can never silently regress (a subcommand without exitOverride would
// reintroduce the exit-1 bug).
function addSubcommand(cmd: ReturnType<typeof scanCommand>): void {
  cmd.exitOverride()
  cmd.configureOutput({ outputError: () => {} })
  program.addCommand(cmd)
}

addSubcommand(initCommand())
addSubcommand(scanCommand())
addSubcommand(loginCommand())
addSubcommand(logoutCommand())
addSubcommand(statusCommand())
addSubcommand(upgradeCommand())
addSubcommand(gateCommand())
addSubcommand(ignoreCommand())
addSubcommand(historyCommand())
addSubcommand(hookCommand())
addSubcommand(setupCommand())
addSubcommand(agentsCommand())
addSubcommand(uninstallCommand())
addSubcommand(schemaCommand())
addSubcommand(feedbackCommand())
addSubcommand(rateCommand())
addSubcommand(telemetryCommand())
// Commands of engine modules that are built and not switched off (none while every module is a stub).
const MODULE_COMMAND_NAMES = registerModuleCommands(planModules(), addSubcommand, new Set(program.commands.map((c) => c.name())))

// ---------------------------------------------------------------------------
// `help` / `?` subcommand: the same command table as --help
// ---------------------------------------------------------------------------
program.addCommand(
  new Command('help')
    .description('Show the command list (same as --help)')
    .action(() => {
      // Same table as `--help`: one generator, no hand-written list.
      program.outputHelp()
    })
)

// ---------------------------------------------------------------------------
// Bare invocation (no subcommand) → branded quickstart screen
// Allow excess arguments so unknown commands don't get swallowed as "too many args".
// We detect unrecognised tokens in the IIFE below and route them to the friendly
// unknown-command handler.
// ---------------------------------------------------------------------------
program.allowExcessArguments(true)
program.action(() => {
  program.outputHelp()
})

// ---------------------------------------------------------------------------
// Levenshtein distance — for closest-command suggestion
// ---------------------------------------------------------------------------
function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  )
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1])
    }
  }
  return dp[m][n]
}

// The commands of 0.13. The six in NEW_COMMAND_NAMES (core/command-names.ts, one list for every command) are
// registered by their own modules; a name here without a registered command answers UNKNOWN_COMMAND until then.
const ALL_COMMAND_NAMES: readonly string[] = [
  'scan', 'init', 'login', 'logout', 'history', 'hook', 'schema', 'feedback', 'rate', 'telemetry', 'help', 'agents',
  ...NEW_COMMAND_NAMES,
  ...MODULE_COMMAND_NAMES,
]

/** The one UNKNOWN_COMMAND / UNKNOWN_OPTION exit: template on stderr, envelope on stdout with --json, exit 2. */
function failUsage(code: 'UNKNOWN_COMMAND' | 'UNKNOWN_OPTION', message: string, fixHint?: string): void {
  const optionHelp = `shipguard ${process.argv.slice(2).find((a) => !a.startsWith('-')) ?? ''} --help`.replace('  ', ' ')
  const env = buildErrorEnvelope({
    code,
    message,
    cliVersion: CLI_VERSION,
    ...(code === 'UNKNOWN_OPTION'
      ? { fix: `See the options with: ${optionHelp}`, command: optionHelp, extra: { argument: /'(--?[\w-]+)/.exec(message)?.[1] } }
      : fixHint ? { fix: fixHint } : {}),
  })
  emitError(env, { machine: process.argv.includes('--json') || process.argv.includes('--sarif') })
}

function closestCommand(input: string): string | undefined {
  const names = [...ALL_COMMAND_NAMES]
  let best: string | undefined
  let bestDist = Infinity
  for (const name of names) {
    const d = levenshtein(input.toLowerCase(), name)
    if (d < bestDist) {
      bestDist = d
      best = name
    }
  }
  // Only suggest if reasonably close (within 3 edits)
  return bestDist <= 3 ? best : undefined
}

// ---------------------------------------------------------------------------
// Parse — catch Commander errors for unknown commands / options
// ---------------------------------------------------------------------------
;(async () => {
  // With CI set every stderr line starts with `shipguard: `; before any output.
  installCiStderrPrefix()
  // Pre-parse check: if first non-flag token is not a known command name
  // and is not a flag, it's an unknown command — intercept before Commander
  // so we can emit a friendly message and exit 2 cleanly.
  const KNOWN_COMMANDS = new Set(ALL_COMMAND_NAMES)
  const firstNonFlag = process.argv.slice(2).find(a => !a.startsWith('-'))

  if (firstNonFlag && firstNonFlag !== '?' && !KNOWN_COMMANDS.has(firstNonFlag)) {
    const suggestion = closestCommand(firstNonFlag)
    failUsage(
      'UNKNOWN_COMMAND',
      `shipguard has no command "${firstNonFlag}".`,
      suggestion ? `Did you mean \`shipguard ${suggestion}\`? See all commands: shipguard help` : undefined,
    )
    process.exit(2)
  }

  try {
    await program.parseAsync(process.argv)
    // A command may have only SET process.exitCode (it never calls process.exit with output queued).
    // Exit now, once stdout and stderr are drained, so a late open handle cannot hold the run open.
    exitWhenDrained()
  } catch (err) {
    if (err instanceof CommanderError) {
      // Unknown command: code is 'commander.unknownCommand'
      if (err.code === 'commander.unknownCommand') {
        const unknownToken = process.argv.slice(2).find(a => !a.startsWith('-')) ?? '?'
        const suggestion = closestCommand(unknownToken)
        failUsage(
          'UNKNOWN_COMMAND',
          `shipguard has no command "${unknownToken}".`,
          suggestion ? `Did you mean \`shipguard ${suggestion}\`? See all commands: shipguard help` : undefined,
        )
        process.exit(2)
      }
      // Commander handled the event cleanly (--version, --help displayed) → exit 0
      if (err.exitCode === 0) {
        process.exit(0)
      }
      // Other Commander errors (unknown option, missing arg, bad value) → UNKNOWN_OPTION, exit 2
      failUsage('UNKNOWN_OPTION', err.message.replace(/^error:\s*/i, '').replace(/^./, (c) => c.toLowerCase()))
      process.exit(2)
    }
    // Non-Commander errors propagate to the uncaughtException handler
    throw err
  }
})()
