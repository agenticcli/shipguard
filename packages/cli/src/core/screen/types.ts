/**
 * screen/types.ts: what the one scan screen is drawn from. Plain data only: the builders fill it, layout.ts draws it.
 * The same model serves `scan code`, `scan pr`, `scan agents` and `scan full`.
 */

export type View = 'code' | 'pr' | 'agents' | 'full'
export type Level = 'high' | 'medium' | 'low'

/** One cell of an area row: no issue, not followed (high, medium, low), or not checked (the check had no file or setting to look at). */
export type Mark = 'ok' | 'H' | 'M' | 'L' | 'none'

/** How sure we are: `measured` is true only for a level that comes from the shipped levels data. A declared level is shown with a star. */
export interface Sure {
  level: Level
  measured: boolean
}

/** Text with a style class; a line is a list of these, never a string with markup in it. */
export type Cls = '' | 'br' | 'white' | 'ac' | 'acb' | 'dim' | 'grey' | 'ok' | 'md' | 'hi' | 'crit' | 'lo'
export type Seg = readonly [Cls, string]

export type Rating = { kind: 'score'; value: number } | { kind: 'dash' } | { kind: 'none' } | { kind: 'pro' }

export interface RowModel {
  name: string
  /** The name on the narrow layout. */
  short: string
  rating: Rating
  /** null = no check ran in the area (empty cell). */
  sure: Sure | null
  marks: Mark[]
  /** The words at the end of the row. */
  result: Seg[]
  /** A Pro-only area on a Free run: the name is grey and the rating cell says Pro. */
  proOnly?: boolean
}

export interface CardModel {
  title: string
  note: string
  /** Rows of area lines, or plain text lines (a card with a sentence in it). */
  rows?: RowModel[]
  lines?: Array<{ text: string; dim?: boolean }>
}

export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info'

export interface FindingRow {
  severity: FindingSeverity
  sure: Sure
  /** `file:line` when known. */
  loc: string | null
  title: string
  /** One short fix line, shown dim under a blocking finding. */
  fix: string | null
  /** Only the full rulebook found it (Pro runs only). */
  pro: boolean
  blocking: boolean
}

export interface PlanWords {
  /** null = signed in but the plan could not be read. */
  plan: 'free' | 'pro' | null
  signedIn: boolean
}

export interface LastLine {
  plan: PlanWords
  /** `12 of 1,000`, only when the signed plan data carries both numbers. */
  used: string | null
  /** How many rulebook scans this run used (null = unknown, nothing is said). */
  runUsed: number | null
  /** Offer the sign-in and upgrade pointers (false in CI and with promotion muted). */
  promo: boolean
}

export interface ScreenModel {
  view: View
  plan: PlanWords
  project: string
  /** `84 files`, `13 hooks`, `4 sub-agent files`. */
  found: string[]
  when: string
  cards: CardModel[]
  findings: { shown: FindingRow[]; total: number; pointer: string | null }
  /** Lines that carry safety or agent-contract meaning, between Top findings and Summary. Already cleaned text. */
  extras: string[]
  summary: {
    /** `5 findings`, or `7 not followed` for the agents view. */
    head: string
    counts: { critical: number; high: number; medium: number; low: number }
    showSplit: boolean
    /** The words after `Blocks a push: `. `none` is drawn green. */
    blocks: string
    next: string
  }
  last: LastLine
}

export interface RenderOpts {
  /** Columns to draw: 100 (wide) or 72 (narrow). Use `resolveWidth`. */
  width: number
  color: boolean
  unicode: boolean
}
