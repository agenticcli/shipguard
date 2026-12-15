/**
 * screen/code-areas.ts: the code areas of the scan screen, from what this run really did. Pure.
 *
 * Every check the CLI runs belongs to one area (the registry below: the 30 module checks and the bundled key rules), and every
 * served rule that ran is mapped to one area by its id. A check shows a square only when it had a file to look at: the module
 * checks are judged by the file names they read, the rules by their own file glob. A check with no matching file shows `-`.
 * The rows always add up to what ran: a finding whose check is not in the registry is still shown, in its area.
 *
 * Levels: a check id in the shipped levels data shows its measured level; any other check shows the level its rule declares,
 * with a star. The level of an area is the lowest level among its checks that ran (a star when any of them is unmeasured).
 */
import type { Finding, QualityGateRule } from '@agenticcli/shared'
import { fileGlobMatches, categoryFromRuleId } from '../pro-scanner.js'
import { confidenceOf, type LevelSource } from '../../modules/report/confidence.js'
import type { Level, Mark, Sure } from './types.js'

export type CodeAreaId = 'keys' | 'auth' | 'payments' | 'database' | 'deploy' | 'other' | 'packages'

export const CODE_AREA_NAMES: Readonly<Record<CodeAreaId, { name: string; short: string }>> = {
  keys: { name: 'Keys and secrets', short: 'Keys and secrets' },
  auth: { name: 'Auth and routes', short: 'Auth and routes' },
  payments: { name: 'Payments and webhooks', short: 'Payments, webhooks' },
  database: { name: 'Database', short: 'Database' },
  deploy: { name: 'Deploy and config', short: 'Deploy and config' },
  other: { name: 'Other checks', short: 'Other checks' },
  packages: { name: 'Known flaws in packages', short: 'Package flaws' },
}

/** The five areas every run shows, in order. `other` and `packages` come after them. */
export const CODE_AREA_ORDER: readonly CodeAreaId[] = ['keys', 'auth', 'payments', 'database', 'deploy', 'other', 'packages']

type Paths = readonly string[]

interface RegCheck {
  id: string
  area: Exclude<CodeAreaId, 'other' | 'packages'>
  /** The level the check declares for itself (its findings carry it). */
  declared: Level
  /** True when this run scanned a file the check can judge. */
  applies: (paths: Paths) => boolean
}

const some = (re: RegExp) => (paths: Paths): boolean => paths.some((p) => re.test(p))
const any = (): ((paths: Paths) => boolean) => (paths) => paths.length > 0
const CODE_FILE = /\.[cm]?[jt]sx?$/i

/** The checks of the hand-written modules (30), by the file names each one reads. */
const MODULE_CHECKS: readonly RegCheck[] = [
  { id: 'hardcoded_secret', area: 'keys', declared: 'high', applies: any() },
  { id: 'exposed_env', area: 'keys', declared: 'high', applies: some(/(^|\/)\.env(\.(?!example$|sample$|template$)[^/]+)?$/i) },
  { id: 'public_admin_route', area: 'auth', declared: 'medium', applies: some(/(^|\/)page\.[cm]?[jt]sx?$/i) },
  { id: 'auth_route_without_guard', area: 'auth', declared: 'medium', applies: some(/\.[cm]?[jt]s$/i) },
  { id: 'payment_webhook_without_signature_check', area: 'payments', declared: 'medium', applies: (p) => p.some((f) => CODE_FILE.test(f) && /webhook|stripe/i.test(f)) },
  { id: 'missing_idempotency', area: 'payments', declared: 'low', applies: (p) => p.some((f) => CODE_FILE.test(f) && /api\/.*(checkout|billing|subscription|payment)/i.test(f)) },
  { id: 'missing_error_handling', area: 'payments', declared: 'low', applies: (p) => p.some((f) => CODE_FILE.test(f) && /api\/.*(checkout|billing|subscription|payment)/i.test(f)) },
  { id: 'db-drop-table', area: 'database', declared: 'high', applies: some(/\.sql$/i) },
  { id: 'db-drop-column', area: 'database', declared: 'high', applies: some(/\.sql$/i) },
  { id: 'db-truncate', area: 'database', declared: 'high', applies: some(/\.sql$/i) },
  { id: 'db-delete-without-where', area: 'database', declared: 'high', applies: some(/\.sql$/i) },
  { id: 'db-alter-drop', area: 'database', declared: 'medium', applies: some(/\.sql$/i) },
  { id: 'pkg-json-unparseable-database', area: 'database', declared: 'high', applies: some(/(^|\/)package\.json$/) },
  { id: 'db-push-in-scripts', area: 'database', declared: 'high', applies: some(/(^|\/)package\.json$/) },
  { id: 'db-schema-without-migration', area: 'database', declared: 'medium', applies: (p) => p.includes('prisma/schema.prisma') },
  { id: 'pkg-json-unparseable-deployment', area: 'deploy', declared: 'high', applies: some(/(^|\/)package\.json$/) },
  { id: 'deployment_cors_wildcard', area: 'deploy', declared: 'high', applies: some(/(^|\/)next\.config\.[cm]?[jt]s$/) },
  { id: 'deployment_source_maps_exposed', area: 'deploy', declared: 'high', applies: some(/(^|\/)next\.config\.[cm]?[jt]s$/) },
  { id: 'deployment_missing_x_frame_options', area: 'deploy', declared: 'medium', applies: some(/(^|\/)next\.config\.[cm]?[jt]s$/) },
  { id: 'deployment_missing_x_content_type', area: 'deploy', declared: 'medium', applies: some(/(^|\/)next\.config\.[cm]?[jt]s$/) },
  { id: 'deployment_docker_root_user', area: 'deploy', declared: 'medium', applies: some(/(^|\/)Dockerfile(\.[^/]+)?$/) },
  { id: 'deployment_docker_unpinned_image', area: 'deploy', declared: 'high', applies: some(/(^|\/)Dockerfile(\.[^/]+)?$/) },
  { id: 'deployment_compose_unpinned_image', area: 'deploy', declared: 'high', applies: some(/(^|\/)(docker-)?compose[^/]*\.ya?ml$/i) },
  { id: 'deployment_vercel_broad_rewrite', area: 'deploy', declared: 'medium', applies: some(/(^|\/)vercel\.json$/) },
  { id: 'deployment_vercel_missing_headers', area: 'deploy', declared: 'medium', applies: some(/(^|\/)vercel\.json$/) },
  { id: 'deployment_netlify_missing_headers', area: 'deploy', declared: 'medium', applies: some(/(^|\/)netlify\.toml$/) },
  { id: 'deployment_missing_env_example', area: 'deploy', declared: 'high', applies: some(/(^|\/)\.env$/) },
  { id: 'deployment_env_undocumented_keys', area: 'deploy', declared: 'high', applies: (p) => p.some((f) => /(^|\/)\.env$/.test(f)) && p.some((f) => /(^|\/)\.env\.(example|sample)$/.test(f)) },
  { id: 'deployment_config_cors_wildcard_origin', area: 'deploy', declared: 'medium', applies: some(/\.(json|ya?ml|toml)$|(^|\/)[^/]*(config|settings)[^/]*\.[cm]?[jt]s$/i) },
  { id: 'deployment_config_debug_mode', area: 'deploy', declared: 'medium', applies: some(/\.(json|ya?ml|toml)$|(^|\/)[^/]*(config|settings)[^/]*\.[cm]?[jt]s$/i) },
]

/** Served rules (and findings) by the end of their id that belong with the package flaws, whatever their category says. */
const PACKAGE_RULE = /\.advisory\.|\.config\.(vulnerable-|outdated-[^.]*advisories)/

const AREA_BY_CATEGORY: Readonly<Record<string, CodeAreaId>> = {
  secrets: 'keys', auth: 'auth', payments: 'payments', database: 'database', deployment: 'deploy', config: 'deploy',
  injection: 'other', crypto: 'other', 'supply-chain': 'other',
}

/** The area of a rule or finding id (its category is the fallback when the id says nothing). */
export function areaOfRule(id: string, category: string | undefined): CodeAreaId {
  if (PACKAGE_RULE.test(id)) return 'packages'
  const cat = categoryFromRuleId(id) ?? category
  return (cat !== undefined ? AREA_BY_CATEGORY[cat] : undefined) ?? 'other'
}

export interface CodeCheckRun {
  id: string
  /** The rule's own level, measured or declared. */
  sure: Sure
  applied: boolean
  /** Active findings of this check, in the order the run produced them. */
  findings: Finding[]
  /** Served by the full rulebook (not a general rule). */
  served: boolean
}

export interface CodeArea {
  id: CodeAreaId
  checks: CodeCheckRun[]
}

export interface CodeAreasInput {
  /** Active findings (not suppressed). */
  findings: readonly Finding[]
  /** Paths of the files (and virtual files) the rules ran over. */
  paths: Paths
  /** The bundled general rules that ran (the 13 key rules). */
  generalRules: readonly QualityGateRule[]
  /** The rules the full rulebook added that ran this time (empty when it did not run). */
  servedRules: readonly QualityGateRule[]
  levels: Readonly<Record<string, LevelSource>>
}

const LEVEL_OF: Record<string, Level> = { HIGH: 'high', MEDIUM: 'medium', LOW: 'low' }
const LEVEL_RANK: Record<Level, number> = { high: 2, medium: 1, low: 0 }

/** The level of a rule: measured when its id is in the levels data, else what the rule declares (medium when it says nothing). */
export function ruleSure(id: string, declared: Level, levels: Readonly<Record<string, LevelSource>>): Sure {
  const src = levels[id]
  if (src !== undefined) {
    const c = confidenceOf(src)
    if (c.percent !== undefined) return { level: c.level, measured: true }
  }
  return { level: declared, measured: false }
}

/** The level of one finding: its rule's measured level, but never above what the finding itself declares (a stand-in key is low). */
export function findingSure(f: Pick<Finding, 'id' | 'confidence'>, levels: Readonly<Record<string, LevelSource>>): Sure {
  const declared = LEVEL_OF[f.confidence ?? 'MEDIUM'] ?? 'medium'
  const rule = ruleSure(f.id, declared, levels)
  return f.confidence === 'LOW' && rule.measured ? { level: 'low', measured: false } : rule
}

/** The lowest level among the checks that ran, with a star when any of them is unmeasured. null when none ran. */
export function areaSure(checks: readonly CodeCheckRun[]): Sure | null {
  const ran = checks.filter((c) => c.applied)
  if (ran.length === 0) return null
  const lowest = ran.reduce((a, c) => (LEVEL_RANK[c.sure.level] < LEVEL_RANK[a] ? c.sure.level : a), ran[0]!.sure.level)
  return { level: lowest, measured: ran.every((c) => c.sure.measured) }
}

/** The mark of one check: not checked, no issue, or the worst severity among its findings. */
export function markOf(c: CodeCheckRun): Mark {
  if (!c.applied) return 'none'
  if (c.findings.length === 0) return 'ok'
  const worst = c.findings.some((f) => f.severity === 'critical' || f.severity === 'high') ? 'H' : c.findings.some((f) => f.severity === 'medium') ? 'M' : 'L'
  return worst
}

/** Does any scanned path match the glob? One answer per glob. */
function globMemo(paths: Paths): (glob: string) => boolean {
  const memo = new Map<string, boolean>()
  return (glob) => {
    const known = memo.get(glob)
    if (known !== undefined) return known
    const hit = glob === '' ? paths.length > 0 : paths.some((p) => fileGlobMatches(p, glob))
    memo.set(glob, hit)
    return hit
  }
}

/** Every code area, in screen order, with the checks that ran. `other` and `packages` are present only when something ran in them. */
export function buildCodeAreas(i: CodeAreasInput): CodeArea[] {
  const matches = globMemo(i.paths)
  const byArea = new Map<CodeAreaId, CodeCheckRun[]>(CODE_AREA_ORDER.map((a) => [a, []]))
  const byId = new Map<string, CodeCheckRun>()
  const add = (area: CodeAreaId, run: CodeCheckRun): void => {
    byArea.get(area)!.push(run)
    byId.set(run.id, run)
  }
  for (const c of MODULE_CHECKS) add(c.area, { id: c.id, sure: ruleSure(c.id, c.declared, i.levels), applied: c.applies(i.paths), findings: [], served: false })
  for (const r of i.generalRules) {
    add(areaOfRule(r.id, r.category), { id: r.id, sure: ruleSure(r.id, LEVEL_OF[r.confidence ?? 'MEDIUM'] ?? 'medium', i.levels), applied: matches(r.matcher.fileGlob), findings: [], served: false })
  }
  for (const r of i.servedRules) {
    if (byId.has(r.id)) continue
    add(areaOfRule(r.id, r.category), { id: r.id, sure: ruleSure(r.id, LEVEL_OF[r.confidence ?? 'MEDIUM'] ?? 'medium', i.levels), applied: matches(r.matcher.fileGlob), findings: [], served: true })
  }
  // A finding goes to its own check; a finding of a check the registry does not list is shown as a check of its area, never dropped.
  for (const f of i.findings) {
    const own = byId.get(f.id)
    if (own !== undefined) {
      own.applied = true
      own.findings.push(f)
      continue
    }
    const run: CodeCheckRun = { id: f.id, sure: findingSure(f, i.levels), applied: true, findings: [f], served: false }
    add(areaOfRule(f.id, f.category), run)
  }
  const present = (a: CodeAreaId): boolean => (a === 'other' ? byArea.get(a)!.some((c) => c.applied) : a === 'packages' ? byArea.get(a)!.length > 0 : true)
  return CODE_AREA_ORDER.filter(present).map((id) => ({ id, checks: byArea.get(id)! }))
}
