/**
 * modules/plugin-cache: where installed plugins and skills came from.
 *
 * It takes no part in the scan seam (no token, no collector, no command), so the registry entry stays a stub on purpose:
 * the work is plain facts, joined to the agent facts in `facts.ts` (read through the same consent-bounded reader as the rest of
 * `shipguard agents`). What each fact means (severity, wording, fix) comes from served rows by fact key, never from here.
 * Also here: `launch-pins.ts` (pure source and launch classifiers) and `pre-install.ts` (look at a named folder before installing).
 */
import { stubModule } from '../types.js'

export const module = stubModule('plugin-cache')
