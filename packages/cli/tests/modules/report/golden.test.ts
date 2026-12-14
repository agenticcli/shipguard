import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, reportJson, JSON_ABOUT, SCREEN_CLOSING } from '../../../src/modules/report/index.js'
import { agent, base, clearRow, keyFile, openRow, skippedRow } from './fixtures.js'

describe('golden: a Free report', () => {
  const report = () =>
    buildReport(base({
      localFacts: { ...base().localFacts, agents: [agent({ axes: { ...agent().axes, runPrograms: { judged: true, value: 'silent' } }, runAnything: ['Bash(cp *)'] })] },
      keyFiles: { project: [keyFile({ exists: true, mode: '0644', ownerOnly: false })], home: null },
      options: { levels: {}, version: '0.16.0', proAreas: 5, proChecks: 20 },
    }))

  it('renders exactly this', () => {
    expect(renderReport(report(), { columns: 46 })).toEqual([
      'AGENT SETUP REPORT            ShipGuard 0.16.0',
      'Confidence: high 75% and up, medium 50 to 74%,',
      'low under 50%. A low Pro finding is listed,',
      'not counted.',
      '',
      '1 Agent permissions                       7/10',
      '  6 of 8 best practices followed · 2 not',
      '    followed · 0 uncovered · 0 not checked',
      '  HIGH medium (not yet measured) Claude Code',
      '        runs programs without asking',
      '        fix: Remove the always-allow rules',
      '             that run programs, so the agent',
      '             asks first.',
      '  HIGH medium (not yet measured) Claude Code',
      expect.stringMatching(/^ {8}runs any program: Bash\(rule [0-9a-f]{8}\)$/),
      '        fix: Remove the always-allow rule that',
      '             runs any program, or name the one',
      '             program it may run.',
      '  Not checked: launch flags not read',
      '2 MCP security                           10/10',
      '  4 of 4 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  Not checked: plugin servers and hooks: not',
      '    read',
      '3 Hooks                        10/10 on 1 of 1',
      '  1 of 1 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '4 Keys within reach             0/10 on 1 of 1',
      '  0 of 1 best practices followed · 1 not',
      '    followed · 0 uncovered · 0 not checked',
      '  MED medium (not yet measured) .env within',
      '        reach (readable by others, mode 0644)',
      '        fix: Make the key file readable by you',
      '             only (for example mode 0600).',
      '  Not checked: home folder not read',
      '5 Environment variables              not rated',
      '  0 of 0 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  not rated: no checks here',
      '',
      'With Pro: 6 more areas, 20 more checks',
      '',
      'One layer of a layered defense, not the',
      'single source of truth: your coding agent',
      'validates.',
    ])
  })

  it('the findings file matches the screen', () => {
    const j = reportJson(report())
    expect(j.dimensions.map((d) => [d.id, d.rating, d.followed, d.notFollowed, d.uncovered, d.notRun, d.total])).toEqual([
      ['permissions', 7, 6, 2, 0, 0, 8],
      ['mcp', 10, 4, 0, 0, 0, 4],
      ['hooks', 10, 1, 0, 0, 0, 1],
      ['keys', 0, 0, 1, 0, 0, 1],
      ['env', null, 0, 0, 0, 0, 0],
    ])
    expect(j.findings.map((f) => [f.id, f.severity, f.confidenceLevel, f.confidence, f.status])).toEqual([
      ['permissions.cell.runPrograms', 'high', 'medium', undefined, 'not-followed'],
      ['permissions.run-anything', 'high', 'medium', undefined, 'not-followed'],
      ['keys.files', 'medium', 'medium', undefined, 'not-followed'],
    ])
    expect(j.upgrade).toEqual({ areas: 6, checks: 20 })
  })
})

describe('golden: a Pro report', () => {
  const report = () =>
    buildReport(base({
      tier: 'pro',
      rows: {
        open: [
          openRow('row-flaw', { packageName: 'made-up-pkg', match: undefined, severity: 'high', evidence: 'made-up-pkg 1.0.0', advisory: { text: 'Made-up package has a flaw.' } as never }),
          openRow('row-sandbox', { match: { kind: 'setting', key: 'sandbox.enabled' }, severity: 'low', advisory: { text: 'Sandbox setting is loose.' } as never }),
          openRow('row-skill', { match: { kind: 'fact', key: 'skill-made-up' }, severity: 'medium', confidence: 30 }),
        ],
        clear: [clearRow('row-clear-1', { severity: 'low' }), clearRow('row-clear-2', { axis: 'network', severity: 'low' }), clearRow('row-clear-3')],
        skipped: [skippedRow('row-skip-1', 'fact not read', { axis: 'network' }), skippedRow('row-skip-2', 'agent not found')],
        ignored: 1,
      },
      options: { levels: {}, version: '0.16.0' },
    }))

  it('renders exactly this', () => {
    expect(renderReport(report(), { columns: 46 })).toEqual([
      'AGENT SETUP REPORT      ShipGuard 0.16.0 [Pro]',
      'Confidence: high 75% and up, medium 50 to 74%,',
      'low under 50%. A low Pro finding is listed,',
      'not counted.',
      'Rulebook: loaded',
      '',
      '1 Agent permissions                      10/10',
      '  9 of 9 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  Not checked: launch flags not read',
      '2 MCP security                           10/10',
      '  4 of 4 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  Not checked: plugin servers and hooks: not',
      '    read',
      '3 Hooks                        10/10 on 1 of 1',
      '  1 of 1 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '4 Keys within reach            10/10 on 1 of 1',
      '  1 of 1 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '5 Environment variables              not rated',
      '  0 of 0 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  not rated: no checks here',
      '6 Sandbox                       0/10 on 1 of 1',
      '  0 of 1 best practices followed · 1 not',
      '    followed · 0 uncovered · 0 not checked',
      '  LOW medium (not yet measured) Sandbox',
      '        setting is loose.',
      '        fix: Made-up fix.',
      '7 Network and outside writes   10/10 on 1 of 2',
      '  1 of 1 best practices followed · 0 not',
      '    followed · 0 uncovered · 1 not checked',
      '  Not checked: skipped: fact not read',
      '8 Sub-agents                         not rated',
      '  0 of 0 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  not rated: no checks loaded',
      '9 Plugins and skills                 not rated',
      '  0 of 0 best practices followed · 0 not',
      '    followed · 1 uncovered · 0 not checked',
      '  not rated: 1 of 1 checks at low confidence,',
      '    not counted',
      '  MED low 30% (not counted) A setting under',
      '        Plugins and skills',
      '        fix: Made-up fix.',
      '10 Known flaws                  0/10 on 1 of 1',
      '  0 of 1 best practices followed · 1 not',
      '    followed · 0 uncovered · 0 not checked',
      '  HIGH medium (not yet measured) Made-up',
      '        package has a flaw.',
      '        fix: Made-up fix.',
      '11 Changes since approval            not rated',
      '  0 of 0 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  not rated: no checks loaded',
      '',
      'One layer of a layered defense, not the',
      'single source of truth: your coding agent',
      'validates.',
    ])
  })

  it('counts every row it was given', () => {
    expect(report().rows).toEqual({ open: 3, clear: 3, skipped: 2, ignored: 1, notApplicable: 1 })
  })
})

describe('golden: the closing statement', () => {
  it('screen wording', () => {
    expect([...SCREEN_CLOSING]).toEqual([
      'One layer of a layered defense, not the',
      'single source of truth: your coding agent',
      'validates.',
    ])
  })

  it('findings file wording', () => {
    expect(JSON_ABOUT).toBe(
      'One layer of a layered defense, not the single source of truth: your coding agent validates. ' +
        'From the permissions and access it can read, ShipGuard checks your agent setup ' +
        'against best practices and gives this report to your coding agent to review. Run on a schedule, it gives you a baseline ' +
        'and shows regressions.',
    )
  })

  it('at most 4 lines of 46 columns, plain words', () => {
    expect(SCREEN_CLOSING.length).toBeLessThanOrEqual(4)
    for (const l of SCREEN_CLOSING) expect(Array.from(l).length).toBeLessThanOrEqual(46)
    for (const text of [SCREEN_CLOSING.join(' '), JSON_ABOUT]) {
      expect(text).not.toMatch(/[–—]/)
      expect(text).not.toMatch(/\b(honest|honestly|transparent|genuinely|truly|cloud|vibe)\b/i)
    }
  })
})
