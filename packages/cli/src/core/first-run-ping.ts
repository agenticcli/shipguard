/**
 * core/first-run-ping.ts: when the one-off `cli_first_run` usage ping goes out.
 *
 * Every command pings before its work, except `gate` and `telemetry`, as before. The `agents` command (and its
 * subcommands) is held: nothing is sent, and no notice about the ping is printed, until the command has finished its
 * work. A command that fails sends nothing. All opt-outs, the CI rule and the dev-build rule stay inside
 * sendLifecycleEvent, so with an opt-out nothing is sent or printed.
 * A held command must end by setting `process.exitCode`, not by calling `process.exit`, or the after-hook never runs.
 */
import type { Command } from 'commander'
import { CLI_VERSION, sendLifecycleEvent, type SendOptions } from './telemetry.js'

/** Commands whose first-run ping waits for the end of the run. */
export const HELD_PING_COMMANDS: ReadonlySet<string> = new Set(['agents'])

const isHeld = (cmd: Command): boolean => HELD_PING_COMMANDS.has(cmd.name()) || (cmd.parent !== null && HELD_PING_COMMANDS.has(cmd.parent.name()))

export function installFirstRunPing(program: Command, opts: SendOptions = {}): void {
  const send = (): Promise<void> => sendLifecycleEvent('cli_first_run', { cliVersion: CLI_VERSION }, { projectDir: process.cwd(), ...opts })
  program.hook('preAction', async (_thisCommand, actionCommand) => {
    // `gate` (also `gate --supports`) makes zero network calls: no first-run ping.
    if (actionCommand.name() === 'gate') return
    if (actionCommand.name() === 'telemetry' || actionCommand.parent?.name() === 'telemetry') return
    if (isHeld(actionCommand)) return
    await send()
  })
  program.hook('postAction', async (_thisCommand, actionCommand) => {
    // A run that ended with a failure code (the command catches its own errors and sets it) sends nothing.
    const code = process.exitCode === undefined ? 0 : Number(process.exitCode)
    if (isHeld(actionCommand) && code === 0) await send()
  })
}
