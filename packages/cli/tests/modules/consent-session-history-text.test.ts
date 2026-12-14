/**
 * The session-history question tells the truth about what is kept: the screen may show names, the findings file in the project keeps
 * counts only, and nothing is sent. The text must say so, and must not promise that nothing is stored.
 */
import { describe, expect, it } from 'vitest'
import { CONSENT_QUESTIONS } from '../../src/modules/consent.js'

const text = CONSENT_QUESTIONS['session-history-read']

describe('the session-history question', () => {
  it('says only counts are kept in the findings file, no names are saved, and nothing is sent', () => {
    expect(text).toMatch(/only counts are kept/i)
    expect(text).toMatch(/findings file/i)
    expect(text).toMatch(/no names are saved/i)
    expect(text).toMatch(/nothing is sent/i)
  })

  it('does not promise that nothing is stored', () => {
    expect(text).not.toMatch(/stores and sends nothing/i)
    expect(text).not.toMatch(/nothing (is )?(kept|stored|saved)/i)
  })
})

describe('the session-history question names every kind of name the reader takes', () => {
  it('names tool, tool server, skill, sub-agent and hook names, the first word of shell commands, and where the full list is', () => {
    expect(text).toMatch(/tool name/i)
    expect(text).toMatch(/server name/i)
    expect(text).toMatch(/skill name/i)
    expect(text).toMatch(/sub-agent/i)
    expect(text).toMatch(/hook/i)
    expect(text).toMatch(/first word of each shell command/i)
    expect(text).toContain('Full list: shipguard agents --what-it-reads')
  })
})

describe('the home-folder question names every file kind the reader opens', () => {
  const reach = CONSENT_QUESTIONS['agent-reach-read']
  it('names the git settings files opened after the yes', () => {
    expect(reach).toContain('~/.gitconfig')
    expect(reach).toContain('~/.config/git/config')
  })
})
