/** The Squares screen: golden frames from made-up facts, and properties that hold for any input. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, renderSquares, squaresOf, textWidth, type AccountView, type Report, type SquaresOptions } from '../../../src/modules/report/index.js'
import { agent, base, clearRow, keyFile, openRow } from './fixtures.js'

// eslint-disable-next-line no-control-regex
const stripColor = (s: string): string => s.replace(/\u001b\[[0-9;]*m/g, '')
const plain = (lines: string[]): string[] => lines.map(stripColor)

const freeReport = (): Report =>
  buildReport(base({
    localFacts: { ...base().localFacts, agents: [agent({ axes: { ...agent().axes, runPrograms: { judged: true, value: 'silent' } }, runAnything: ['Bash(cp *)'] })] },
    keyFiles: { project: [keyFile({ exists: true, mode: '0644', ownerOnly: false })], home: null },
    options: { version: '0.16.0' },
  }))

const proReport = (): Report =>
  buildReport(base({
    tier: 'pro',
    keyFiles: { project: [keyFile({ exists: true, mode: '0644', ownerOnly: false })], home: null },
    rows: {
      open: [
        openRow('t-perm-1', { severity: 'high', match: { kind: 'setting', key: 'aSetting' }, evidence: 'made-up permission evidence', advisory: undefined }),
        openRow('t-srv-1', { severity: 'medium', match: { kind: 'fact', key: 'server-a' }, evidence: 'made-up server evidence' }),
        openRow('t-box-1', { severity: 'high', match: { kind: 'setting', key: 'sandboxSetting' }, evidence: 'made-up sandbox evidence' }),
        openRow('t-sub-1', { severity: 'low', match: { kind: 'agentFile', key: 'agent-a' }, evidence: 'made-up sub-agent evidence' }),
      ],
      clear: [
        clearRow('t-perm-2', { match: { kind: 'setting', key: 'bSetting' } }),
        clearRow('t-srv-2', { match: { kind: 'fact', key: 'server-b' } }),
        clearRow('t-box-2', { match: { kind: 'setting', key: 'sandboxOther' } }),
        clearRow('t-plug-1', { match: { kind: 'fact', key: 'skill-a' } }),
      ],
      skipped: [],
      ignored: 0,
    },
    options: { version: '0.16.0' },
  }))

const HEADER = { agents: ['Claude Code'], project: '~/code/demo', when: '13 Dec 09:12' }
const opts = (over: Partial<SquaresOptions> = {}): SquaresOptions => ({
  columns: 100, rows: 30, color: true, unicode: true, tier: 'free', found: [{ kind: 'key files', project: 1, user: null }], header: HEADER, ...over,
})
const SIGNED_OUT: AccountView = { signedIn: false, plan: null }
const FREE_IN: AccountView = { signedIn: true, plan: 'free' }
const PRO_IN: AccountView = { signedIn: true, plan: 'pro', scansUsed: 10, scansAllowance: 1000 }
const PRO_NO_COUNT: AccountView = { signedIn: true, plan: 'pro' }

describe('golden frames: Free', () => {
  it('100x30, colour and Unicode', () => {
    expect(plain(renderSquares(freeReport(), opts({ account: SIGNED_OUT })))).toMatchInlineSnapshot(`
      [
        " ShipGuard · agent setup report · Free                     Claude Code · ~/code/demo · 13 Dec 09:12 ",
        " Found  1 key file",
        "",
        " ■ followed   ××× not followed (high, medium, low)   ? uncovered   · not checked, or Pro only",
        " Agent permissions        7/10  ××■■■ ■■■  2 not followed",
        " MCP security            10/10  ■■■■       0 not followed",
        " Hooks                   10/10  ■          0 not followed",
        " Keys within reach        0/10  ×          1 not followed",
        " Sandbox                   Pro             Pro only",
        " Network and writes        Pro             Pro only",
        " Sub-agents                Pro             Pro only",
        " Plugins and skills        Pro             Pro only",
        " Known flaws               Pro             Pro only",
        "",
        " Top findings  3 of 3",
        " HIGH 100%  Claude Code runs programs without asking  fix: Remove the always-allow rules that run...",
        " HIGH 100%  Claude Code runs any program: Bash(rule 10dbf8df)  fix: Remove the always-allow rule ...",
        " MED  100%  .env within reach (readable by others, mode 0644)  fix: Make the key file readable by...",
        "",
        " If the 2 high are fixed:  not followed 3 → 1 · Agent permissions 7 → 10",
        " 14 of 14 best practices checked: 11 followed · 3 not followed (2 high · 1 medium · 0 low)",
        " Not checked 0: launch flags not read; plugin servers and hooks, Codex hook trust: not read; home",
        "   folder not read",
        "",
        " Free run, not signed in. To sign in: shipguard login",
        " Pro checks 5 more areas on this same setup: sandbox, network, sub-agents, plugins, known flaws.",
        " Try Pro: shipguard upgrade",
        " Reads setup files, runs no model: same setup, same report, whatever model or agent did the work.",
        " One layer of a layered defense, not the single source of truth: your coding agent validates.",
        " Findings file  .shipguard/agents-report.json  →  fix details: shipguard agents --json",
      ]
    `)
  })
  it('100x30, no colour, ASCII marks', () => {
    expect(renderSquares(freeReport(), opts({ color: false, unicode: false, account: SIGNED_OUT }))).toMatchInlineSnapshot(`
      [
        " ShipGuard - agent setup report - Free                     Claude Code - ~/code/demo - 13 Dec 09:12 ",
        " Found  1 key file",
        "",
        " # followed   H M L not followed (high, medium, low)   ? uncovered   - not checked   . Pro only",
        " Agent permissions        7/10  HH### ###  2 not followed",
        " MCP security            10/10  ####       0 not followed",
        " Hooks                   10/10  #          0 not followed",
        " Keys within reach        0/10  M          1 not followed",
        " Sandbox                   Pro             Pro only",
        " Network and writes        Pro             Pro only",
        " Sub-agents                Pro             Pro only",
        " Plugins and skills        Pro             Pro only",
        " Known flaws               Pro             Pro only",
        "",
        " Top findings  3 of 3",
        " HIGH 100%  Claude Code runs programs without asking  fix: Remove the always-allow rules that run...",
        " HIGH 100%  Claude Code runs any program: Bash(rule 10dbf8df)  fix: Remove the always-allow rule ...",
        " MED  100%  .env within reach (readable by others, mode 0644)  fix: Make the key file readable by...",
        "",
        " If the 2 high are fixed:  not followed 3 -> 1 - Agent permissions 7 -> 10",
        " 14 of 14 best practices checked: 11 followed - 3 not followed (2 high - 1 medium - 0 low)",
        " Not checked 0: launch flags not read; plugin servers and hooks, Codex hook trust: not read; home",
        "   folder not read",
        "",
        " Free run, not signed in. To sign in: shipguard login",
        " Pro checks 5 more areas on this same setup: sandbox, network, sub-agents, plugins, known flaws.",
        " Try Pro: shipguard upgrade",
        " Reads setup files, runs no model: same setup, same report, whatever model or agent did the work.",
        " One layer of a layered defense, not the single source of truth: your coding agent validates.",
        " Findings file  .shipguard/agents-report.json  ->  fix details: shipguard agents --json",
      ]
    `)
  })
  it('80x24, colour and Unicode', () => {
    expect(plain(renderSquares(freeReport(), opts({ columns: 80, rows: 24, account: SIGNED_OUT })))).toMatchInlineSnapshot(`
      [
        " ShipGuard · agent setup report · Free               ~/code/demo · 13 Dec 09:12 ",
        " Found  1 key file",
        " ■ followed  ××× not followed  ? uncovered  · not checked",
        " Agent permissions        7/10  ××■■■ ■■■  2 not followed",
        " MCP security            10/10  ■■■■       0 not followed",
        " Hooks                   10/10  ■          0 not followed",
        " Keys within reach        0/10  ×          1 not followed",
        " Sandbox                   Pro             Pro only",
        " Network and writes        Pro             Pro only",
        " Sub-agents                Pro             Pro only",
        " Plugins and skills        Pro             Pro only",
        " Known flaws               Pro             Pro only",
        " Top findings  3 of 3",
        " HIGH 100%  Claude Code runs programs without asking  fix: Remove the always-...",
        " HIGH 100%  Claude Code runs any program: Bash(rule 10dbf8df)  fix: Remove th...",
        " MED  100%  .env within reach (readable by others, mode 0644)  fix: Make the ...",
        " If the 2 high are fixed:  not followed 3 → 1 · Agent permissions 7 → 10",
        " 14 of 14 checked: 11 followed · 3 not followed",
        " Not checked 0",
        " Free run, not signed in. To sign in: shipguard login",
        " Try Pro: shipguard upgrade",
        " One layer of a layered defense, not the single source of truth: have your",
        " coding agent validate the findings.",
        " Findings  .shipguard/agents-report.json  →  details: shipguard agents --json",
      ]
    `)
  })
  it('80x24, no colour, ASCII marks', () => {
    expect(renderSquares(freeReport(), opts({ columns: 80, rows: 24, color: false, unicode: false, account: SIGNED_OUT }))).toMatchInlineSnapshot(`
      [
        " ShipGuard - agent setup report - Free               ~/code/demo - 13 Dec 09:12 ",
        " Found  1 key file",
        " # followed  H M L not followed  ? uncovered  - not checked  . Pro only",
        " Agent permissions        7/10  HH### ###  2 not followed",
        " MCP security            10/10  ####       0 not followed",
        " Hooks                   10/10  #          0 not followed",
        " Keys within reach        0/10  M          1 not followed",
        " Sandbox                   Pro             Pro only",
        " Network and writes        Pro             Pro only",
        " Sub-agents                Pro             Pro only",
        " Plugins and skills        Pro             Pro only",
        " Known flaws               Pro             Pro only",
        " Top findings  3 of 3",
        " HIGH 100%  Claude Code runs programs without asking  fix: Remove the always-...",
        " HIGH 100%  Claude Code runs any program: Bash(rule 10dbf8df)  fix: Remove th...",
        " MED  100%  .env within reach (readable by others, mode 0644)  fix: Make the ...",
        " If the 2 high are fixed:  not followed 3 -> 1 - Agent permissions 7 -> 10",
        " 14 of 14 checked: 11 followed - 3 not followed",
        " Not checked 0",
        " Free run, not signed in. To sign in: shipguard login",
        " Try Pro: shipguard upgrade",
        " One layer of a layered defense, not the single source of truth: have your",
        " coding agent validate the findings.",
        " Findings  .shipguard/agents-report.json  ->  details: shipguard agents --json",
      ]
    `)
  })
  it('colour without Unicode and Unicode without colour both use the ASCII marks', () => {
    const a = renderSquares(freeReport(), opts({ color: true, unicode: false, account: SIGNED_OUT }))
    const b = renderSquares(freeReport(), opts({ color: false, unicode: true, account: SIGNED_OUT }))
    expect(plain(a).join('\n')).not.toMatch(/[■×]/)
    expect(b.join('\n')).not.toMatch(/[■×]/)
  })
  it('numbers for the Pro rows are drawn only when they are passed in', () => {
    const without = renderSquares(freeReport(), opts({ color: false, unicode: false })).join('\n')
    expect(without).not.toMatch(/\. \./)
    expect(without).toMatch(/Sandbox\s+Pro\s+Pro only/)
    const withTotals = renderSquares(freeReport(), opts({ color: false, unicode: false, proTotals: { sandbox: 7, network: 6, subagents: 3, plugins: 11, flaws: 8 } })).join('\n')
    expect(withTotals).toMatch(/Sandbox\s+Pro\s+\.{5} \.{2}\s+7 best practices/)
  })
})

describe('golden frames: Pro', () => {
  it('100x30, colour and Unicode', () => {
    expect(plain(renderSquares(proReport(), opts({ tier: 'pro', account: PRO_IN })))).toMatchInlineSnapshot(`
      [
        " ShipGuard · agent setup report · Pro                      Claude Code · ~/code/demo · 13 Dec 09:12 ",
        " Found  1 key file",
        "",
        " ■ followed   ××× not followed (high, medium, low)   ? uncovered   · not checked, or Pro only",
        " Agent permissions        8/10  ×■■■■ ■■■■  1 not followed",
        " MCP security             8/10  ×■■■■       1 not followed",
        " Hooks                   10/10  ■           0 not followed",
        " Keys within reach        0/10  ×           1 not followed",
        " Sandbox                  0/10  ×           1 not followed",
        " Network and writes       -/10              not rated: no checks loaded",
        " Sub-agents               0/10  ×           1 not followed",
        " Plugins and skills       -/10              not rated: no checks loaded",
        " Known flaws              -/10              not rated: no checks loaded",
        "",
        " Top findings  5 of 5",
        " HIGH 100%  made-up permission evidence  fix: Made-up fix.",
        " HIGH 100%  made-up sandbox evidence  fix: Made-up fix.",
        " MED   75%  made-up server evidence  fix: Made-up fix.",
        " MED  100%  .env within reach (readable by others, mode 0644)  fix: Make the key file readable by...",
        " LOW  100%  made-up sub-agent evidence  fix: Made-up fix.",
        "",
        " If the 2 high are fixed:  not followed 5 → 3 · Agent permissions 8 → 10 · Sandbox 0 → 10",
        " 18 of 18 best practices checked: 13 followed · 5 not followed (2 high · 2 medium · 1 low) · 4 notes",
        " Not checked 0: launch flags not read; plugin servers and hooks, Codex hook trust: not read; home",
        "   folder not read",
        "",
        " Pro plan · 10/1000 rulebook scans used this month",
        " Reads setup files, runs no model: same setup, same report, whatever model or agent did the work.",
        " One layer of a layered defense, not the single source of truth: your coding agent validates.",
        " Findings file  .shipguard/agents-report.json  →  fix details: shipguard agents --json",
      ]
    `)
  })
  it('80x24, no colour, ASCII marks', () => {
    expect(renderSquares(proReport(), opts({ tier: 'pro', columns: 80, rows: 24, color: false, unicode: false, account: PRO_IN }))).toMatchInlineSnapshot(`
      [
        " ShipGuard - agent setup report - Pro  Claude Code - ~/code/demo - 13 Dec 09:12 ",
        " Found  1 key file",
        " # followed  H M L not followed  ? uncovered  - not checked  . Pro only",
        " Agent permissions        8/10  H#### ####  1 not followed",
        " MCP security             8/10  M####       1 not followed",
        " Hooks                   10/10  #           0 not followed",
        " Keys within reach        0/10  M           1 not followed",
        " Sandbox                  0/10  H           1 not followed",
        " Network and writes       -/10              not rated: no checks loaded",
        " Sub-agents               0/10  L           1 not followed",
        " Plugins and skills       -/10              not rated: no checks loaded",
        " Known flaws              -/10              not rated: no checks loaded",
        " Top findings  3 of 5 - 2 more in the findings file",
        " HIGH 100%  made-up permission evidence  fix: Made-up fix.",
        " HIGH 100%  made-up sandbox evidence  fix: Made-up fix.",
        " MED   75%  made-up server evidence  fix: Made-up fix.",
        " If the 2 high are fixed:  not followed 5 -> 3 - Agent permissions 8 -> 10",
        " 18 of 18 checked: 13 followed - 5 not followed - 4 notes",
        " Not checked 0: launch flags not read; plugin servers and hooks, Codex hook",
        "   trust: not read; home folder not read",
        " Pro plan - 10/1000 rulebook scans used this month",
        " One layer of a layered defense, not the single source of truth: have your",
        " coding agent validate the findings.",
        " Findings  .shipguard/agents-report.json  ->  details: shipguard agents --json",
      ]
    `)
  })
})

describe('the account block, three states', () => {
  const accountLinesOf = (lines: string[]): string[] => plain(lines).filter((l) => /not signed in|Signed in|Pro checks|Try Pro|Pro plan/.test(l))
  const sizes: Array<[number, number]> = [[100, 30], [80, 24]]
  // The line saying what Pro adds is given up first when rows run out (80x24 with three findings kept).
  const adds = (columns: number, rows: number): string[] => rows < 30 && columns === 80 ? [] : [columns === 100
    ? ' Pro checks 5 more areas on this same setup: sandbox, network, sub-agents, plugins, known flaws.'
    : ' Pro checks 5 more areas: sandbox, network, sub-agents, plugins, known flaws.']

  for (const [columns, rows] of sizes) {
    it(`signed out, ${columns}x${rows}: the sign-in command, then what Pro adds and how to try it`, () => {
      expect(accountLinesOf(renderSquares(freeReport(), opts({ columns, rows, account: SIGNED_OUT })))).toEqual([
        ' Free run, not signed in. To sign in: shipguard login',
        ...adds(columns, rows),
        ' Try Pro: shipguard upgrade',
      ])
    })
    it(`signed in on Free, ${columns}x${rows}`, () => {
      expect(accountLinesOf(renderSquares(freeReport(), opts({ columns, rows, account: FREE_IN })))).toEqual([
        ' Signed in (plan: Free).',
        ...adds(columns, rows),
        ' Try Pro: shipguard upgrade',
      ])
    })
    it(`signed in on Pro with the count, ${columns}x${rows}: no upgrade line`, () => {
      expect(accountLinesOf(renderSquares(proReport(), opts({ columns, rows, tier: 'pro', account: PRO_IN })))).toEqual([' Pro plan · 10/1000 rulebook scans used this month'])
    })
    it(`signed in on Pro without the count, ${columns}x${rows}: the plan alone, no guess`, () => {
      const lines = accountLinesOf(renderSquares(proReport(), opts({ columns, rows, tier: 'pro', account: PRO_NO_COUNT })))
      expect(lines).toEqual([' Pro plan'])
    })
  }

  it('one number alone is not a count', () => {
    expect(accountLinesOf(renderSquares(proReport(), opts({ tier: 'pro', account: { signedIn: true, plan: 'pro', scansUsed: 10 } })))).toEqual([' Pro plan'])
    expect(accountLinesOf(renderSquares(proReport(), opts({ tier: 'pro', account: { signedIn: true, plan: 'pro', scansAllowance: 1000 } })))).toEqual([' Pro plan'])
  })

  it('the counts of what Pro adds come only from what the caller passes', () => {
    const r = freeReport()
    r.upgrade = { areas: 5, checks: 54 }
    const line = accountLinesOf(renderSquares(r, opts({ columns: 140, account: SIGNED_OUT })))[1]
    expect(line).toBe(' Pro checks 54 more best practices in 5 more areas on this same setup: sandbox, network, sub-agents, plugins, known flaws.')
    expect(accountLinesOf(renderSquares(freeReport(), opts({ account: SIGNED_OUT })))[1]).not.toMatch(/\d+ more best practices/)
  })

  it('the server plan name and usage sentence are cleaned, and nothing identifying is printed', () => {
    const out = plain(renderSquares(proReport(), opts({ tier: 'pro', account: { signedIn: true, plan: 'pro', planName: 'Team\u001b[31m', usageText: 'x'.repeat(200) } }))).join('\n')
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/\u001b/)
    expect(out).not.toMatch(/@/)
    expect(out).toContain('Team\\x1b[31m plan')
  })

  it('the plain block has one account line in each state', () => {
    // The plain block wraps at 46 columns, so the account line may take two rows.
    const line = (a: AccountView): string => {
      const all = renderReport(freeReport(), { account: a })
      const base = renderReport(freeReport())
      const added = all.filter((l) => !base.includes(l))
      return added.map((l) => l.trim()).join(' ')
    }
    expect(line(SIGNED_OUT)).toBe('Free run, not signed in. Sign in: shipguard login')
    expect(line(FREE_IN)).toBe('Signed in (plan: Free). Try Pro: shipguard upgrade')
    expect(line(PRO_IN)).toBe('Pro plan · 10/1000 rulebook scans used this month')
    expect(renderReport(freeReport())).toEqual(renderReport(freeReport(), {}))
  })

  it('no plan number is written in the module source', () => {
    for (const f of ['account.ts', 'squares.ts']) {
      const src = readFileSync(new URL(`../../../src/modules/report/${f}`, import.meta.url), 'utf8')
      const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
      expect(code).not.toMatch(/\b(1000|500|100000|2000|5000|10000)\b/)
    }
  })
})

describe('a changed list of areas', () => {
  // The areas are data: the screen draws whatever the report carries, in its order, whatever their ids and number (up to 12).
  const withAreas = (n: number): Report => {
    const r = proReport()
    const first = r.dimensions[0]!
    r.dimensions = Array.from({ length: n }, (_, i) => ({ ...first, id: `area-${i}` as never, number: i + 1, name: `Made-up area number ${i + 1}` }))
    return r
  }
  it.each([9, 10, 12])('%i areas: every area is drawn in the report order, inside the width and the row budget', (n) => {
    for (const [columns, rows] of [[100, 30], [80, 24]] as const) {
      const lines = plain(renderSquares(withAreas(n), opts({ columns, rows, tier: 'pro', account: PRO_IN })))
      expect(lines.length).toBeLessThanOrEqual(rows)
      for (const l of lines) expect(textWidth(l)).toBeLessThanOrEqual(columns)
      const at = Array.from({ length: n }, (_, i) => lines.findIndex((l) => l.includes(`Made-up area number ${i + 1}`.slice(0, 20))))
      expect(at.every((x) => x >= 0)).toBe(true)
      expect(at).toEqual([...at].sort((a, b) => a - b))
    }
  })
  it('a Free report still shows the Pro-only rows beside a changed area list', () => {
    const r = freeReport()
    r.dimensions = r.dimensions.slice(0, 2)
    const out = plain(renderSquares(r, opts({ account: SIGNED_OUT }))).join('\n')
    expect(out).toMatch(/Sandbox\s+Pro\s+Pro only/)
  })
})

describe('no weekly line', () => {
  it('is never printed, and no placeholder stands in for it', () => {
    const out = plain(renderSquares(freeReport(), opts())).join('\n')
    expect(out).not.toMatch(/Last 7 days|week|planned/i)
  })
})

describe('notes', () => {
  it('prints each note wrapped inside the row budget, after the account block', () => {
    const lines = plain(renderSquares(freeReport(), opts({ notes: ['2 changes since you approved on 14 Dec. Approve: shipguard agents approve'] })))
    expect(lines.filter((l) => l.includes('since you approved'))).toHaveLength(1)
    expect(lines.length).toBeLessThanOrEqual(30)
  })
})

describe('what is found', () => {
  it('a kind found nowhere is left out, and a place that was not read is never printed as 0', () => {
    const found = [
      { kind: 'tool servers' as const, project: 1, user: 2 },
      { kind: 'hooks' as const, project: 0, user: null },
      { kind: 'key files' as const, project: 1, user: null },
    ]
    const out = plain(renderSquares(freeReport(), opts({ found })))
    expect(out[1]).toBe(' Found  3 tool servers (1 project, 2 user) · 1 key file')
    expect(out.join('\n')).not.toMatch(/0 hooks|0 key files/)
  })
  it('falls back to totals only when the place split does not fit', () => {
    const found = [{ kind: 'tool servers' as const, project: 1, user: 2 }]
    const out = plain(renderSquares(freeReport(), opts({ found, columns: 80, rows: 24 })))
    expect(out[1]).toContain('3 tool servers')
  })
  it('no line at all when nothing was counted', () => {
    expect(plain(renderSquares(freeReport(), opts({ found: [] }))).join('\n')).not.toMatch(/Found/)
  })
})

describe('properties', () => {
  const reports: Array<[string, Report, 'free' | 'pro']> = [['free', freeReport(), 'free'], ['pro', proReport(), 'pro']]
  const accounts: AccountView[] = [SIGNED_OUT, FREE_IN, PRO_IN, PRO_NO_COUNT]
  const sizes: Array<[number, number]> = [[100, 30], [80, 24], [120, 40], [90, 24], [100, 12], [80, 8]]
  const modes: Array<[boolean, boolean]> = [[true, true], [true, false], [false, true], [false, false]]

  it('no line is wider than the terminal and the row budget holds, for every size, mode and account', () => {
    for (const [, report, tier] of reports) for (const [columns, rows] of sizes) for (const [color, unicode] of modes) for (const account of accounts) {
      const lines = renderSquares(report, opts({ columns, rows, color, unicode, tier, account }))
      if (columns < 80) continue
      const budget = Math.min(rows, columns >= 100 ? 30 : 24)
      expect(lines.length).toBeLessThanOrEqual(Math.max(1, budget))
      for (const l of lines) expect(textWidth(stripColor(l))).toBeLessThanOrEqual(columns)
    }
  })

  it('the same input gives the same output', () => {
    for (const [, report, tier] of reports) {
      const o = opts({ tier, account: PRO_IN })
      expect(renderSquares(report, o)).toEqual(renderSquares(report, o))
    }
  })

  it('without colour no escape byte is written', () => {
    for (const [, report, tier] of reports) {
      // eslint-disable-next-line no-control-regex
      expect(renderSquares(report, opts({ tier, color: false })).join('\n')).not.toMatch(/\u001b/)
    }
  })

  it('the squares of an area are as many as its best practices, in the order not followed, uncovered, followed, not checked', () => {
    for (const [, report] of reports) for (const d of report.dimensions) {
      const kinds = squaresOf(d, report.findings)
      expect(kinds.length).toBe(d.total)
      expect(kinds.filter((k) => k === 'followed').length).toBe(d.followed)
      expect(kinds.filter((k) => k === 'high' || k === 'medium' || k === 'low').length).toBe(d.notFollowed)
      const order = ['high', 'medium', 'low', 'uncovered', 'followed', 'notChecked']
      const idx = kinds.map((k) => order.indexOf(k))
      expect(idx).toEqual([...idx].sort((a, b) => a - b))
    }
  })

  it('the squares drawn in an area equal its practices when the line is wide enough', () => {
    const r = proReport()
    const lines = plain(renderSquares(r, opts({ tier: 'pro', color: false, unicode: false })))
    for (const d of r.dimensions) {
      const row = lines.find((l) => l.startsWith(` ${({ network: 'Network and writes' } as Record<string, string>)[d.id] ?? d.name} `))!
      const marks = row.replace(/^.{32}/, '').split(/\s{2,}/)[0]!
      expect(marks.replace(/ /g, '').length).toBe(d.total)
    }
  })

  it('the "if the high are fixed" numbers equal a recomputation', () => {
    for (const [, report] of reports) for (const d of report.dimensions) {
      const high = report.findings.filter((f) => f.dimension === d.id && f.shown && f.status === 'not-followed' && f.severity === 'high').length
      expect(d.high).toBe(high)
      expect(d.ifHighFixed).toBe(d.rating === null ? null : Math.floor((10 * (d.followed + high)) / d.checked))
    }
    const lines = plain(renderSquares(freeReport(), opts()))
    expect(lines.some((l) => l.startsWith(' If the 2 high are fixed:  not followed 3 → 1 · Agent permissions 7 → 10'))).toBe(true)
  })

  it('a hostile name cannot add a control character, a colour code or a line', () => {
    const evil = '\u001b[31mred\u001b]0;title\u0007\r\n‮gnp.exe\u0000'
    const r = freeReport()
    r.findings[0]!.title = evil
    r.findings[0]!.fix = evil
    const lines = renderSquares(r, opts({ color: false, header: { agents: [evil], project: evil, when: evil }, found: [], findingsFile: evil }))
    // eslint-disable-next-line no-control-regex
    for (const l of lines) expect(l).not.toMatch(/[\u0000-\u001f\u007f-\u009f‪-‮]/)
    expect(lines.join('\n')).toContain('\\x1b')
    // Coloured output has only the colour codes the renderer writes itself.
    const coloured = renderSquares(r, opts({ color: true, header: { agents: [evil] } }))
    // eslint-disable-next-line no-control-regex
    for (const l of coloured) expect(stripColor(l)).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/)
  })

  it('under 80 columns the plain block is printed', () => {
    for (const [, report, tier] of reports) for (const account of [undefined, SIGNED_OUT, PRO_IN]) {
      const lines = renderSquares(report, opts({ columns: 79, rows: 50, tier, ...(account ? { account } : {}) }))
      expect(lines).toEqual(renderReport(report, { ...(account ? { account } : {}) }))
    }
  })

  it('the screen uses no banned word and no dash', () => {
    const banned = /\b(pass|passed|fail|failed|safe|unsafe|verdict|score|grade|honest|transparent|genuinely|truly|cloud|vibe)\b|[–—]|!/i
    for (const [, report, tier] of reports) for (const account of accounts) for (const [columns, rows] of [[100, 30], [80, 24]] as const) {
      expect(plain(renderSquares(report, opts({ columns, rows, tier, account }))).join('\n')).not.toMatch(banned)
    }
  })
})
