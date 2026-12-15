/**
 * Golden snapshots of the scan screen: `scan full`, `scan code` and `scan agents`, Free signed out and Pro signed in, at 100 and 72
 * columns, with colour (the ANSI golden) and without (NO_COLOR: the same text, no escape bytes). One fixture project, one fake
 * machine, a fixed date. The command code runs in this process; the Pro rulebook reply is a stub of the server's contract (made-up
 * rows and one made-up served code rule). Every name and text here is made up.
 *
 * Update the goldens after a deliberate change: UPDATE_GOLDENS=1 pnpm exec vitest run tests/output/screen-goldens.test.ts
 * (SCREEN_GOLDENS_OUT=<folder> also writes the rendered ANSI there).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QualityGateRule } from '@agenticcli/shared'
import { loadBundledRules } from '../../src/core/bundled-rules.js'
import { mapAccountPayload, planBlockFrom, acctHash } from '../../src/core/plan.js'
import { ROWS_TOKEN } from '../../src/commands/agents-rows.js'
import { switchRuleId } from '../../src/modules/token.js'
import { ROW_RULE_PREFIX } from '../../src/modules/fact-rows/rows.js'
import { makeSandbox, removeSandboxes, saveConsent, type Sandbox } from '../e2e/helpers/agents-harness.js'
import { DEMO_ROWS, entryOf } from '../e2e/helpers/agents-inproc.js'

vi.setConfig({ testTimeout: 60_000 })

const SUB = 'user_golden'
const NOW_S = Math.floor(Date.now() / 1000)
const FIXED_DAY = new Date('2026-12-14T10:00:00.000Z')

/** The stubbed server's reply: the general rules, one served code rule for the package file, the rows switch and the made-up rows. */
function servedRules(): QualityGateRule[] {
  const base = loadBundledRules()[0]!
  const served = (id: string, patterns: string[], fileGlob: string): QualityGateRule => ({ ...base, id, tier: 'pro', category: 'config', severity: 'high', confidence: 'HIGH', action: 'warn', matcher: { ...base.matcher, fileGlob, patterns, antiPatterns: [] }, title: 'Example Pro finding one' } as QualityGateRule)
  return [
    ...loadBundledRules(),
    served('example.config.vulnerable-sample-one', ['"next":\\s*"14\\.2\\.0"'], 'package.json'),
    { ...served(switchRuleId(ROWS_TOKEN), ['ON'], '**/*') },
    ...DEMO_ROWS.map((r, i) => served(`${ROW_RULE_PREFIX}zz${i}`, [entryOf(r)], '**/*')),
  ]
}

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.mock('../../src/core/pro-scanner.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/pro-scanner.js')>()),
  fetchProRules: vi.fn().mockImplementation(async () => ({
    rules: servedRules(),
    creditsRemaining: undefined,
    rulesVersion: 'golden-release-1',
    plan: {
      block: planBlockFrom(mapAccountPayload({ iat: NOW_S, exp: NOW_S + 3600, label: 'Pro', account: { status: 'active', text: 'Renews soon.' }, usage: { percent: 1, state: 'ok', used: 12, allowance: 1000, counted: true } }), 'live'),
      token: 'doc', live: true,
    },
    acct: acctHash(SUB), partial: false, tiersApplied: ['free', 'pro'], areaByRuleId: {},
  })),
}))
vi.mock('../../src/core/telemetry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/telemetry.js')>()),
  sendTelemetry: vi.fn(), telemetryState: () => 'off',
}))

const { scanCommand } = await import('../../src/commands/scan.js')

const here = dirname(fileURLToPath(import.meta.url))
const GOLDEN_DIR = join(here, 'screen-goldens')
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url')

/** The fixture project: an app with a webhook route, a package file and a `.claude` folder (the made-up demo setup). */
function fixture(): Sandbox {
  const sb = makeSandbox('demo')
  mkdirSync(join(sb.project, 'app/api/webhooks/stripe'), { recursive: true })
  writeFileSync(join(sb.project, 'package.json'), JSON.stringify({ name: 'demo-app', version: '1.0.0', dependencies: { next: '14.2.0' } }))
  writeFileSync(join(sb.project, 'app/api/webhooks/stripe/route.ts'), "import Stripe from 'stripe'\nexport async function POST(req: Request) {\n  const sig = req.headers.get('stripe-signature')\n  Stripe.webhooks.constructEvent(await req.text(), sig!, process.env.STRIPE_WEBHOOK_SECRET!)\n  return new Response('ok')\n}\n")
  return sb
}

let sb: Sandbox
let prevCwd: string
let out: string[]
const realFetch = globalThis.fetch

beforeEach(async () => {
  sb = fixture()
  await saveConsent(sb)
  prevCwd = process.cwd()
  process.chdir(sb.project)
  vi.stubEnv('HOME', sb.home)
  vi.stubEnv('SHIPGUARD_API_KEY', '')
  vi.stubEnv('DO_NOT_TRACK', '1')
  vi.stubEnv('SHIPGUARD_NO_PROMO', '')
  vi.stubEnv('NO_COLOR', '')
  vi.stubEnv('TERM', 'xterm-256color')
  vi.stubEnv('LANG', 'en_US.UTF-8')
  vi.stubEnv('LC_ALL', '')
  vi.stubEnv('CI', '')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FIXED_DAY)
  globalThis.fetch = vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch
  out = []
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.join(' ')) })
})
afterEach(() => {
  process.chdir(prevCwd)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  delete (process.stdout as { isTTY?: boolean }).isTTY
  delete (process.stdout as { columns?: number }).columns
  delete (process.stdout as { hasColors?: unknown }).hasColors
  globalThis.fetch = realFetch
})
afterAll(() => removeSandboxes())

function signIn(): void {
  const dir = join(sb.home, '.config', 'shipguard')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, 'credentials.json'), JSON.stringify({
    accessToken: `${b64({ alg: 'none' })}.${b64({ sub: SUB })}.x`, refreshToken: 'r', expiresAt: Date.now() + 3600_000, apiUrl: 'https://agenticcli.dev',
  }), { mode: 0o600 })
}

type View = 'full' | 'code' | 'agents'

/** Run `shipguard scan <view>` on a terminal of `cols` columns (colour on unless `noColor`) and return what it printed. */
async function screenOf(view: View, plan: 'free' | 'pro', cols: number | null, noColor = false): Promise<string> {
  if (plan === 'pro') signIn()
  if (cols !== null) {
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    Object.defineProperty(process.stdout, 'columns', { value: cols, configurable: true })
    Object.defineProperty(process.stdout, 'hasColors', { value: () => true, configurable: true })
  }
  if (noColor) vi.stubEnv('NO_COLOR', '1')
  await scanCommand().parseAsync(['node', 'scan', view])
  return out.join('\n')
}

const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')
const VIEWS: View[] = ['full', 'code', 'agents']
const PLANS = ['free', 'pro'] as const
const WIDTHS = [101, 72] as const

function compare(name: string, text: string): void {
  const file = join(GOLDEN_DIR, `${name}.ansi`)
  const outDir = process.env['SCREEN_GOLDENS_OUT']
  if (outDir) {
    mkdirSync(outDir, { recursive: true })
    writeFileSync(join(outDir, `${name}.ansi`), `${text}\n`)
  }
  if (process.env['UPDATE_GOLDENS'] === '1') {
    mkdirSync(GOLDEN_DIR, { recursive: true })
    writeFileSync(file, `${text}\n`)
    return
  }
  expect(existsSync(file), `missing golden ${name}: run with UPDATE_GOLDENS=1`).toBe(true)
  expect(`${text}\n`).toBe(readFileSync(file, 'utf8'))
}

describe('golden screens', () => {
  for (const view of VIEWS) {
    for (const plan of PLANS) {
      for (const cols of WIDTHS) {
        const name = `${view}.${plan}.${cols === 72 ? 72 : 100}`
        it(`${name}: the ANSI golden`, async () => {
          compare(name, await screenOf(view, plan, cols))
        })
        it(`${name}: NO_COLOR is the same text with no escape byte`, async () => {
          const plain = await screenOf(view, plan, cols, true)
          expect(plain).not.toMatch(/\x1b/)
          expect(`${plain}\n`).toBe(strip(readFileSync(join(GOLDEN_DIR, `${name}.ansi`), 'utf8')))
        })
      }
    }
  }
})

const { fetchProRules } = vi.mocked(await import('../../src/core/pro-scanner.js'))

describe('one rulebook request, and no served text on disk', () => {
  const files = (dir: string): string[] => {
    const all: string[] = []
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const p = join(d, n)
        if (statSync(p).isDirectory()) walk(p)
        else all.push(p)
      }
    }
    if (existsSync(dir)) walk(dir)
    return all
  }

  beforeEach(() => fetchProRules.mockClear())

  it('scan full asks once, with the rows token on that same request, and counts as one scan', async () => {
    await screenOf('full', 'pro', 101)
    expect(fetchProRules).toHaveBeenCalledTimes(1)
    const [frameworks, , , scanId] = fetchProRules.mock.calls[0]!
    expect(frameworks).toContain(ROWS_TOKEN)
    expect(typeof scanId).toBe('string')
    expect(out.join('\n')).toContain('this run used 1')
  })

  it('scan code asks once without the rows token; scan agents asks once for the rows only; signed out asks nothing', async () => {
    await screenOf('code', 'pro', 101)
    expect(fetchProRules).toHaveBeenCalledTimes(1)
    expect(fetchProRules.mock.calls[0]![0]).not.toContain(ROWS_TOKEN)
    fetchProRules.mockClear()
    out = []
    await scanCommand().parseAsync(['node', 'scan', 'agents'])
    expect(fetchProRules).toHaveBeenCalledTimes(1)
    expect(fetchProRules.mock.calls[0]![5]).toMatchObject({ rowsOnly: true })
    fetchProRules.mockClear()
  })

  it('signed out: scan full makes no rulebook request', async () => {
    await screenOf('full', 'free', 101)
    expect(fetchProRules).not.toHaveBeenCalled()
  })

  it('a Pro scan full leaves no served row text in the report files or the findings file; --json prints it on standard output only', async () => {
    signIn()
    await scanCommand().parseAsync(['node', 'scan', 'full', '--report'])
    const written = files(join(sb.project, '.shipguard')).map((p) => ({ p, text: readFileSync(p, 'utf8') }))
    expect(written.length).toBeGreaterThan(0)
    for (const { p, text } of written) expect(text, p).not.toContain('Made-up fix')
    out = []
    await scanCommand().parseAsync(['node', 'scan', 'full', '--json'])
    const json = JSON.parse(out.join('\n')) as { agentsReport: unknown }
    expect(JSON.stringify(json.agentsReport)).toContain('Made-up fix')
    // The report file that was written after the --json run still holds none.
    for (const p of files(join(sb.project, '.shipguard'))) expect(readFileSync(p, 'utf8'), p).not.toContain('Made-up fix')
  })

  it('scan full --json --report together: standard output carries the served row text, the saved report files carry none', async () => {
    signIn()
    out = []
    await scanCommand().parseAsync(['node', 'scan', 'full', '--json', '--report'])
    const json = JSON.parse(out.join('\n')) as { agentsReport: unknown }
    expect(JSON.stringify(json.agentsReport)).toContain('Made-up fix')
    const written = files(join(sb.project, '.shipguard')).map((p) => ({ p, text: readFileSync(p, 'utf8') }))
    expect(written.length).toBeGreaterThan(0)
    for (const { p, text } of written) expect(text, p).not.toContain('Made-up fix')
  })

  it('scan agents writes no scan history row; scan code does', async () => {
    await scanCommand().parseAsync(['node', 'scan', 'agents'])
    expect(files(join(sb.project, '.shipguard')).some((p) => p.endsWith('history.db'))).toBe(false)
    await scanCommand().parseAsync(['node', 'scan'])
    expect(files(join(sb.project, '.shipguard')).some((p) => p.endsWith('history.db'))).toBe(true)
  })
})
