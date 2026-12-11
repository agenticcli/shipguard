/**
 * The "Rulebook updated" line: shown only when the checks this scan ran differ from the last scan of the same scope, because
 * checks were added. The count is the checks that were not in that last scan; with no earlier scan to compare, or a different
 * scope, nothing is said.
 */
export function rulebookUpdatedLine(coverageChanged: ReadonlyArray<{ reason: string }> | undefined): string | null {
  const n = coverageChanged?.filter((c) => c.reason === 'new-since-baseline').length ?? 0
  if (n === 0) return null
  return `Rulebook updated: ${n} new ${n === 1 ? 'check' : 'checks'} since your last scan.`
}
