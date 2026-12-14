import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, reportJson, JSON_ABOUT, SCREEN_CLOSING } from '../../../src/modules/report/index.js'
import { agent, base, clearRow, keyFile, openRow, skippedRow } from './fixtures.js'

describe('golden: a Free report', () => {
  const report = () =>
    buildReport(base({
      localFacts: { ...base().localFacts, agents: [agent({ axes: { ...agent().axes, runPrograms: { judged: true, value: 'silent' } }, runAnything: ['Bash(cp *)'] })] },
      keyFiles: { project: [keyFile({ exists: true, mode: '0644', ownerOnly: false })], home: null },
      options: { version: '0.16.0', proChecks: 20 },
    }))

  it('renders exactly this', () => {
    expect(renderReport(report(), { columns: 46 })).toEqual([
      'AGENT SETUP REPORT            ShipGuard 0.16.0',
      'Listed: findings at 60% confidence or more.',
      'The rest are counted as uncovered.',
      '',
      '1 Agent permissions                       7/10',
      '  6 of 8 best practices followed · 2 not',
      '    followed · 0 uncovered · 0 not checked',
      '  HIGH 100% Claude Code runs programs without',
      '        asking',
      '        fix: Remove the always-allow rules',
      '             that run programs, so the agent',
      '             asks first.',
      '  HIGH 100% Claude Code runs any program:',
      expect.stringMatching(/^ {8}Bash\(rule [0-9a-f]{8}\)$/),
      '        fix: Remove the always-allow rule that',
      '             runs any program, or name the one',
      '             program it may run.',
      '  Not checked: launch flags not read',
      '2 MCP security                           10/10',
      '  4 of 4 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  Not checked: plugin servers and hooks, Codex',
      '    hook trust: not read',
      '3 Hooks                        10/10 on 1 of 1',
      '  1 of 1 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '4 Keys within reach             0/10 on 1 of 1',
      '  0 of 1 best practices followed · 1 not',
      '    followed · 0 uncovered · 0 not checked',
      '  MED 100% .env within reach (readable by',
      '        others, mode 0644)',
      '        fix: Make the key file readable by you',
      '             only (for example mode 0600).',
      '  Not checked: home folder not read',
      '',
      'With Pro: 5 more areas, 20 more checks',
      '',
      'ShipGuard is one layer of defense, not the',
      'single source of truth. It checks your agent',
      'setup against best practices and hands the',
      'findings to your coding agent to validate.',
    ])
  })

  it('the findings file matches the screen', () => {
    const j = reportJson(report())
    expect(j.dimensions.map((d) => [d.id, d.rating, d.followed, d.notFollowed, d.uncovered, d.notRun, d.total])).toEqual([
      ['permissions', 7, 6, 2, 0, 0, 8],
      ['mcp', 10, 4, 0, 0, 0, 4],
      ['hooks', 10, 1, 0, 0, 0, 1],
      ['keys', 0, 0, 1, 0, 0, 1],
    ])
    expect(j.findings.map((f) => [f.id, f.severity, f.confidence, f.status])).toEqual([
      ['permissions.cell.runPrograms', 'high', 100, 'not-followed'],
      ['permissions.run-anything', 'high', 100, 'not-followed'],
      ['keys.files', 'medium', 100, 'not-followed'],
    ])
    expect(j.upgrade).toEqual({ areas: 5, checks: 20 })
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
          openRow('row-skill', { match: { kind: 'fact', key: 'skill-made-up' }, severity: 'medium', confidence: 30, sample: 50 }),
        ],
        clear: [clearRow('row-clear-1', { severity: 'low' }), clearRow('row-clear-2', { axis: 'network', severity: 'low' }), clearRow('row-clear-3')],
        skipped: [skippedRow('row-skip-1', 'fact not read', { axis: 'network' }), skippedRow('row-skip-2', 'agent not found')],
        ignored: 1,
      },
      options: { version: '0.16.0' },
    }))

  it('renders exactly this', () => {
    expect(renderReport(report(), { columns: 46 })).toEqual([
      'AGENT SETUP REPORT      ShipGuard 0.16.0 [Pro]',
      'Listed: findings at 60% confidence or more.',
      'The rest are counted as uncovered.',
      'Rulebook: loaded',
      '',
      '1 Agent permissions                      10/10',
      '  9 of 9 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  Not checked: launch flags not read',
      '2 MCP security                           10/10',
      '  4 of 4 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  Not checked: plugin servers and hooks, Codex',
      '    hook trust: not read',
      '3 Hooks                        10/10 on 1 of 1',
      '  1 of 1 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '4 Keys within reach            10/10 on 1 of 1',
      '  1 of 1 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '5 Sandbox                       0/10 on 1 of 1',
      '  0 of 1 best practices followed · 1 not',
      '    followed · 0 uncovered · 0 not checked',
      '  LOW 100% Sandbox setting is loose.',
      '        fix: Made-up fix.',
      '6 Network and outside writes   10/10 on 1 of 2',
      '  1 of 1 best practices followed · 0 not',
      '    followed · 0 uncovered · 1 not checked',
      '  Not checked: skipped: fact not read',
      '7 Sub-agents                         not rated',
      '  0 of 0 best practices followed · 0 not',
      '    followed · 0 uncovered · 0 not checked',
      '  not rated: no checks loaded',
      '8 Plugins and skills                 not rated',
      '  0 of 0 best practices followed · 0 not',
      '    followed · 1 uncovered · 0 not checked',
      '  not rated: 1 of 1 checks under the',
      '    confidence threshold',
      '9 Known flaws                   0/10 on 1 of 1',
      '  0 of 1 best practices followed · 1 not',
      '    followed · 0 uncovered · 0 not checked',
      '  HIGH 100% Made-up package has a flaw.',
      '        fix: Made-up fix.',
      '',
      'ShipGuard is one layer of defense, not the',
      'single source of truth. It checks your agent',
      'setup against best practices and hands the',
      'findings to your coding agent to validate.',
    ])
  })

  it('counts every row it was given', () => {
    expect(report().rows).toEqual({ open: 3, clear: 3, skipped: 2, ignored: 1, notApplicable: 1 })
  })
})

describe('golden: the closing statement', () => {
  it('screen wording', () => {
    expect([...SCREEN_CLOSING]).toEqual([
      'ShipGuard is one layer of defense, not the',
      'single source of truth. It checks your agent',
      'setup against best practices and hands the',
      'findings to your coding agent to validate.',
    ])
  })

  it('findings file wording', () => {
    expect(JSON_ABOUT).toBe(
      'ShipGuard is one layer of a layered defense. From the permissions and access it can read, it checks your agent setup ' +
        'against best practices and gives this report to your coding agent to review. Run on a schedule, it gives you a baseline ' +
        'and shows regressions. It is not the single source of truth: have your coding agent validate these findings.',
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
