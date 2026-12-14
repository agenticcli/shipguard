/** The small part of the home settings file the agent facts keep. Paths and names are made up. */
import { describe, expect, it } from 'vitest'
import { claudeJsonSlice } from '../../../../src/modules/agent-card/facts/claude-json.js'

const HOME = '/made/home'
const PROJ = '/made/home/code/demo'

describe('claudeJsonSlice', () => {
  it('keeps only the named keys, this project entry without its servers, and both server lists', () => {
    const s = claudeJsonSlice({
      numStartups: 3,
      history: [{ big: 'object' }],
      mcpServers: { userone: { command: 'x' } },
      projects: {
        [PROJ]: { allowedTools: ['a'], hasTrustDialogAccepted: true, mcpServers: { localone: { command: 'y' } }, nested: { a: 1 } },
        '/made/other': { mcpServers: { notmine: { command: 'z' } } },
      },
    }, PROJ, HOME)
    expect(s.state).toBe('ok')
    if (s.state !== 'ok') return
    // numStartups, history and allowedTools are plain values the checks never use: they are not kept.
    expect(s.plain).toEqual({ project: { hasTrustDialogAccepted: true } })
    expect(s.servers.map((x) => [x.scope, x.name])).toEqual([['user', 'userone'], ['local', 'localone']])
    expect(s.serversOk).toBe(true)
    expect(s.broadTrust).toBe(false)
  })

  it('notes trust given to the home folder, the temp folder or the whole disk', () => {
    for (const p of [HOME, `${HOME}/`, '/tmp', '/']) {
      const s = claudeJsonSlice({ projects: { [p]: { hasTrustDialogAccepted: true } } }, PROJ, HOME)
      expect(s.state === 'ok' && s.broadTrust).toBe(true)
    }
    const narrow = claudeJsonSlice({ projects: { '/made/other': { hasTrustDialogAccepted: true } } }, PROJ, HOME)
    expect(narrow.state === 'ok' && narrow.broadTrust).toBe(false)
  })

  it('a server list it cannot read is marked, never counted as none', () => {
    const s = claudeJsonSlice({ mcpServers: ['not', 'a', 'table'] }, PROJ, HOME)
    expect(s.state === 'ok' && s.serversOk).toBe(false)
  })
})
