/** Synthetic setup facts for the lock tests: made-up names and hashes only. */
import type { AgentFacts, CellFacts, ServerFacts, SetupFacts } from '../../src/modules/change-guard/types.js'

const cell = (value: CellFacts['value'], sandboxed = false): CellFacts => ({ value, judged: true, sandboxed })

export const sha = (n: string): string => n.repeat(64).slice(0, 64)

export function server(over: Partial<ServerFacts> = {}): ServerFacts {
  return {
    name: 'github',
    scope: 'user',
    launchKind: 'npx',
    pkg: '@acme/github-mcp',
    versionText: '1.2.0',
    pinned: 'exact',
    shapeSha256: sha('a'),
    defSha256: sha('b'),
    remoteHost: null,
    hostClass: null,
    scheme: null,
    secrets: [{ name: 'GITHUB_TOKEN', form: 'reference' }],
    autoApprove: false,
    toolsAllowed: null,
    ...over,
  }
}

export function claude(over: Partial<AgentFacts> = {}): AgentFacts {
  return {
    id: 'claude-code',
    version: '2.1.0',
    mode: 'default',
    cells: {
      runPrograms: cell('asks'),
      writeOutsideProject: cell('asks'),
      network: cell('asks'),
      readKeyFiles: cell('asks'),
    },
    allowRules: [{ rule: 'Read(*)', runsAnything: false, scope: 'user' }],
    denyRules: ['Bash(rm -rf *)'],
    settings: {},
    servers: [server()],
    hooks: [],
    plugins: [
      { name: 'acme-tools', scope: 'user', version: '1.4', contentSha256: sha('c'), hookSha256s: [], binSha256s: [], commandSource: false, autoUpdate: false, marketplaceRef: 'main' },
    ],
    skills: [{ name: 'deploy', scope: 'user', scriptSha256: null, contentSha256: sha('d'), allowedTools: [{ rule: 'Bash(git *)', runsAnything: false }] }],
    instructionFiles: [{ path: 'CLAUDE.md', sha256: sha('e') }],
    ...over,
  }
}

export function codex(over: Partial<AgentFacts> = {}): AgentFacts {
  return {
    id: 'codex',
    version: '0.9.0',
    mode: null,
    cells: {
      runPrograms: cell('asks', true),
      writeOutsideProject: cell('none', true),
      network: cell('none', true),
      readKeyFiles: cell('asks', true),
    },
    allowRules: [],
    denyRules: [],
    settings: { 'sandbox_workspace_write.network_access': false, sandbox_mode: 'workspace-write' },
    servers: [],
    hooks: [],
    plugins: [],
    skills: [],
    instructionFiles: [],
    ...over,
  }
}

export const baseFacts = (): SetupFacts => ({ agents: [claude(), codex()] })

/** A deep copy that a test can edit freely. */
export const clone = (f: SetupFacts): SetupFacts => JSON.parse(JSON.stringify(f)) as SetupFacts

export function edit(f: SetupFacts, fn: (claude: AgentFacts, codex: AgentFacts) => void): SetupFacts {
  const c = clone(f)
  fn(c.agents[0] as AgentFacts, c.agents[1] as AgentFacts)
  return c
}
