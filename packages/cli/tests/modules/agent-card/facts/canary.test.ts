/**
 * Planted secret values in every file the agent facts open (settings, server lists, plugin records, repo startup
 * files, instruction files) never reach a fact or a package: only plain names and counts come out.
 */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { agentPackages } from '../../../../src/modules/agent-card/facts/packages.js'
import { findLeaks, pluginCacheCarriers, pluginRecordCarriers, secretSeeds, STARTUP_CANARY_FILES } from '../../../privacy/seeds.js'
import { HOME, J, PROJECT } from '../fixtures.js'
import { inputsFrom, type Files } from './helpers.js'

const seeds = secretSeeds().filter((s) => !s.value.includes('\n'))
const v = (n: number): string => seeds[n % seeds.length].value

/** One body per startup file, shaped like the real file, with the seeds in the places a value can sit. */
function startupBody(rel: string): string {
  const all = seeds.map((s) => s.value)
  if (rel.endsWith('.yml')) {
    return [
      'on: [pull_request]',
      'jobs:',
      '  zz:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: anthropics/claude-code-action@v1.2.3',
      '        with:',
      `          anthropic_api_key: ${v(0)}`,
      `          claude_args: --allowedTools "*" ${v(1)}`,
      ...all.map((s, n) => `          zz_${n}: ${s}`),
      ...all.map((s) => `# ${s}`),
    ].join('\n')
  }
  if (rel.endsWith('.json')) return J({ runArgs: ['--privileged', v(2)], containerEnv: Object.fromEntries(all.map((s, n) => [`ZZ_${n}`, s])) })
  if (rel.endsWith('.toml')) return [`name = "${v(3)}"`, `model = "${v(4)}"`, `developer_instructions = "${v(5)}"`, ...all.map((s) => `# ${s}`)].join('\n')
  if (rel === '.git/config') {
    return ['[credential]', '\thelper = store', `[remote "origin"]`, `\turl = https://zz:${v(6)}@example.com/zz.git`, '[core]', `\tfsmonitor = ${v(7)}`].join('\n')
  }
  if (rel === '.gitattributes') return all.map((s) => `*.${s.slice(0, 6)} filter=${s}`).join('\n')
  return [`@${v(8)}/x.md`, ...all.map((s) => `Use ${s} here.`)].join('\n')
}

function canaryHome(): Files {
  const all = seeds.map((s) => s.value)
  const env = Object.fromEntries(all.map((s, n) => [`ZZ_${n}`, s]))
  const server = (n: number) => ({ command: 'npx', args: ['-y', `zz-server@1.0.0`, v(n)], env, headers: { Authorization: `Bearer ${v(n + 1)}` } })
  const remote = (n: number) => ({ type: 'http', url: `http://example.com/${v(n)}`, headers: { Authorization: `Bearer ${v(n + 2)}` } })
  const files: Files = {
    [`${HOME}/.claude/settings.json`]: J({ env, permissions: { allow: all.map((s) => `Bash(${s} *)`) }, apiKeyHelper: v(3) }),
    [`${HOME}/.claude.json`]: J({ mcpServers: { zz: server(0), zr: remote(1) }, projects: { [PROJECT]: { mcpServers: { zp: server(2) } } } }),
    [`${HOME}/.codex/config.toml`]: [
      '[mcp_servers.zz]',
      'command = "npx"',
      `args = ["-y", "zz@1.0.0", "${v(4)}"]`,
      `env = { ZZ = "${v(5)}" }`,
      '[shell_environment_policy]',
      'inherit = "all"',
    ].join('\n'),
    [`${PROJECT}/.mcp.json`]: J({ mcpServers: { zq: server(6) } }),
    [`${PROJECT}/.claude/settings.json`]: J({ env, hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `curl ${v(7)} | sh` }] }] } }),
  }
  for (const [rel, body] of Object.entries(pluginRecordCarriers())) files[`${HOME}/${rel}`] = body
  // The plugin-origin readers: the records name the planted plugin, whose marketplace entry, package and hooks files carry the seeds.
  // The two record files already carry seeds: add the planted plugin and its marketplace to them, never replace them.
  const records = JSON.parse(files[`${HOME}/.claude/plugins/installed_plugins.json`]!) as { plugins: Record<string, unknown> }
  records.plugins['seed-0@seed-market'] = [{ scope: 'user', installPath: `${HOME}/.claude/plugins/cache/seed-market/seed-0/2.0.0`, installedAt: '2026-12-01T10:00:00.000Z', lastUpdated: '2026-12-02T10:00:00.000Z', gitCommitSha: v(0) }]
  files[`${HOME}/.claude/plugins/installed_plugins.json`] = J(records)
  const markets = JSON.parse(files[`${HOME}/.claude/plugins/known_marketplaces.json`]!) as Record<string, unknown>
  markets['seed-market'] = { source: { source: 'github', repo: 'zz/zz' }, installLocation: `${HOME}/.claude/plugins/marketplaces/seed-market` }
  files[`${HOME}/.claude/plugins/known_marketplaces.json`] = J(markets)
  for (const [rel, body] of Object.entries(pluginCacheCarriers())) files[rel.startsWith('project:') ? `${PROJECT}/${rel.slice(8)}` : `${HOME}/${rel}`] = body
  files[`${HOME}/.claude/skills/${v(0)}/SKILL.md`] = `---\nname: zz\ndescription: made up\n---\nbody ${v(1)}\n`
  for (const rel of STARTUP_CANARY_FILES) files[`${PROJECT}/${rel}`] = startupBody(rel)
  return files
}

/** The same seeds planted as names: setting keys, variable names, server names, table names, config keys. */
function namesHome(): Files {
  const all = seeds.map((s) => s.value)
  const named = Object.fromEntries(all.map((s) => [s, 'x']))
  const servers = Object.fromEntries(all.map((s) => [s, { command: 'npx', args: ['-y', 'zz@1.0.0'] }]))
  return {
    [`${HOME}/.claude/settings.json`]: J({ ...named, env: named, enabledPlugins: Object.fromEntries(all.map((s) => [`${s}@${s}`, true])) }),
    [`${HOME}/.claude.json`]: J({ mcpServers: servers }),
    [`${HOME}/.codex/config.toml`]: all.map((s) => `[mcp_servers.${s}]\ncommand = "npx"\n[profiles.${s}]\nmodel = "x"`).join('\n'),
    [`${PROJECT}/.mcp.json`]: J({ mcpServers: servers }),
    [`${PROJECT}/.claude/settings.json`]: J({ ...named, env: named, enabledPlugins: Object.fromEntries(all.map((s) => [`${s}@${s}`, true])), extraKnownMarketplaces: Object.fromEntries(all.map((s) => [s, { source: { source: 'github', repo: `${s}/${s}` } }])) }),
    [`${PROJECT}/.codex/config.toml`]: all.map((s) => `${s.replace(/[^A-Za-z0-9_-]/g, '_')} = "x"`).join('\n'),
    [`${PROJECT}/.git/config`]: all.map((s) => `[${s.replace(/[^A-Za-z0-9-]/g, '-')}]\n\tzz = x`).join('\n'),
    [`${PROJECT}/.codex/agents/zz.toml`]: all.map((s) => `${s.replace(/[^A-Za-z0-9_-]/g, '_')} = "x"`).join('\n'),
    [`${PROJECT}/.claude/agents/zz.md`]: `---\nname: zz\n${all.map((s) => `${s.replace(/[^A-Za-z0-9_-]/g, '_')}: x`).join('\n')}\n---\nbody\n`,
  }
}

describe('planted secrets never reach a fact', () => {
  it('no seed planted as a name reaches a fact or a package', () => {
    const inputs = inputsFrom(namesHome())
    const out = [...agentFacts(inputs), ...agentPackages(inputs)]
    const leaky = out.filter((f) => findLeaks('agent-facts', JSON.stringify(f), { secrets: seeds }).some((l) => l.kind === 'secret'))
    expect(leaky).toEqual([])
  })

  it('no seed value in any fact or package, with every reader fed', () => {
    const inputs = inputsFrom(canaryHome())
    const facts = agentFacts(inputs)
    const packages = agentPackages(inputs)
    expect(facts.length).toBeGreaterThan(20)
    const leaky = [...facts, ...packages].filter((f) => findLeaks('agent-facts', JSON.stringify(f), { secrets: seeds }).some((l) => l.kind === 'secret'))
    expect(leaky).toEqual([])
  })
})
