/**
 * report/squares.ts: the squares of one agent area: one per best practice, most serious first. Pure.
 * The screen (core/screen/assemble.ts) turns them into the marks of an area.
 */
import type { ReportDimension, ReportFinding } from './types.js'

export type SquareKind = 'high' | 'medium' | 'low' | 'uncovered' | 'followed' | 'notChecked' | 'proOnly'

/** The squares of an area, most serious first. Their number is the number of best practices in the area. */
export function squaresOf(d: ReportDimension, findings: ReportFinding[]): SquareKind[] {
  const mine = findings.filter((f) => f.dimension === d.id && f.status === 'not-followed')
  const high = Math.min(mine.filter((f) => f.severity === 'high').length, d.notFollowed)
  const medium = Math.min(mine.filter((f) => f.severity === 'medium').length, d.notFollowed - high)
  const low = d.notFollowed - high - medium
  const out: SquareKind[] = []
  const add = (k: SquareKind, n: number): void => { for (let i = 0; i < n; i++) out.push(k) }
  add('high', high); add('medium', medium); add('low', low); add('uncovered', d.uncovered); add('followed', d.followed); add('notChecked', d.notRun)
  return out
}
