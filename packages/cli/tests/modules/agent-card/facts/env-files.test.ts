/**
 * Env-file facts: each key true, false and nothing, planted in memory. Every name and text here is made up, and no value
 * is ever a real-looking secret.
 */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { isRealEnvName } from '../../../../src/modules/agent-card/facts/code/env-files.js'
import { PROJECT } from '../fixtures.js'
import { inputsFrom, type Files } from './helpers.js'

const J = JSON.stringify
const at = (n: string): string => `${PROJECT}/${n}`
const valuesOf = (files: Files, key: string, o: Parameters<typeof inputsFrom>[1] = {}): string[] =>
  agentFacts(inputsFrom(files, o)).filter((f) => f.key === key).map((f) => f.value)

describe('which names are real env files', () => {
  it('real: .env, .env.local, .env.production; not: examples, encrypted, key files, strays', () => {
    for (const n of ['.env', '.env.local', '.env.production', '.env.staging']) expect(isRealEnvName(n)).toBe(true)
    for (const n of ['.env.example', '.env.sample', '.env.template', '.env.dist', '.env.defaults', '.env.local.example', '.env.vault', '.env.keys', '.env.bak', '.envrc', 'env', '.environment']) expect(isRealEnvName(n)).toBe(false)
  })
})

describe('env.file-not-ignored', () => {
  const key = 'env.file-not-ignored'
  it('true when no line covers the file; false when one does; false when no env file', () => {
    expect(valuesOf({ [at('.env')]: 'A=x', [at('.gitignore')]: 'node_modules\n' }, key)).toEqual(['true'])
    for (const line of ['.env', '/.env', '.env*', '*.env', '.env.*\n.env', '**/.env*', '.env\r']) {
      expect(valuesOf({ [at('.env')]: 'A=x', [at('.gitignore')]: `# top\n${line}\n` }, key)).toEqual(['false'])
    }
    expect(valuesOf({ [at('.gitignore')]: 'dist\n' }, key)).toEqual(['false'])
  })
  it('each file must be covered', () => {
    const files = { [at('.env')]: 'A=x', [at('.env.local')]: 'A=x', [at('.gitignore')]: '.env\n' }
    expect(valuesOf(files, key)).toEqual(['true'])
    expect(valuesOf({ ...files, [at('.gitignore')]: '.env\n.env.local\n' }, key)).toEqual(['false'])
  })
  it('a folder line and a nested path do not cover a root file', () => {
    expect(valuesOf({ [at('.env')]: 'A=x', [at('.gitignore')]: '.env/\nconfig/.env\n' }, key)).toEqual(['true'])
  })
  it('nothing when a negation mentions env, the file cannot be read, or a glob cannot be judged', () => {
    expect(valuesOf({ [at('.env')]: 'A=x', [at('.gitignore')]: '.env*\n!.env.local\n' }, key)).toEqual([])
    expect(valuesOf({ [at('.env')]: 'A=x', [at('.gitignore')]: { unreadable: 'denied' } }, key)).toEqual([])
    expect(valuesOf({ [at('.env')]: 'A=x', [at('.gitignore')]: '.e[n]v\n' }, key)).toEqual([])
  })
  it('nothing when the project has no .gitignore (a parent or personal ignore file may cover it)', () => {
    expect(valuesOf({ [at('.env')]: 'A=x' }, key)).toEqual([])
  })
  it('a line in the repository exclude file covers the env file too', () => {
    expect(valuesOf({ [at('.env')]: 'A=x', [at('.gitignore')]: 'dist\n', [at('.git/info/exclude')]: '.env\n' }, key)).toEqual(['false'])
  })
})

describe('env.public-prefix-secret-name', () => {
  const key = 'env.public-prefix-secret-name'
  it('true for a browser prefix with a secret word, including after export', () => {
    expect(valuesOf({ [at('.env')]: 'NEXT_PUBLIC_DB_PASSWORD=x' }, key)).toEqual(['true'])
    expect(valuesOf({ [at('.env.local')]: 'export VITE_API_SECRET=x' }, key)).toEqual(['true'])
    expect(valuesOf({ [at('.env')]: 'EXPO_PUBLIC_SERVICE_ROLE_KEY=x' }, key)).toEqual(['true'])
  })
  it('false for public-by-design names and for names without the prefix', () => {
    expect(valuesOf({ [at('.env')]: '# note\nNEXT_PUBLIC_SUPABASE_ANON_KEY=x\nVITE_STRIPE_PUBLISHABLE_KEY=x\nNEXT_PUBLIC_MAP_TOKEN=x\nDB_PASSWORD=x\nSECRET=x' }, key)).toEqual(['false'])
  })
  it('nothing without an env file, with an unreadable one, or with a name that is not a name', () => {
    expect(valuesOf({}, key)).toEqual([])
    expect(valuesOf({ [at('.env')]: { unreadable: 'denied' } }, key)).toEqual([])
    expect(valuesOf({ [at('.env')]: `${'A'.repeat(60)}=x\nB=x` }, key)).toEqual([])
    // a hit is still a hit when another file is unreadable
    expect(valuesOf({ [at('.env')]: { unreadable: 'denied' }, [at('.env.local')]: 'VITE_X_PRIVATE=x' }, key)).toEqual(['true'])
  })
  it('an env file over 256 KiB gives no name facts', () => {
    expect(valuesOf({ [at('.env')]: `NEXT_PUBLIC_A_SECRET=x\n${'#'.repeat(256 * 1024)}` }, key)).toEqual([])
  })
})

describe('env.file-mode-open', () => {
  const key = 'env.file-mode-open'
  const files = { [at('.env')]: 'A=x', [at('.env.local')]: 'A=x' }
  it('true when group or others can read; false when all are 600 or tighter', () => {
    expect(valuesOf(files, key, { modes: { [at('.env')]: 0o100600, [at('.env.local')]: 0o100644 } })).toEqual(['true'])
    expect(valuesOf(files, key, { modes: { [at('.env')]: 0o100640, [at('.env.local')]: 0o100600 } })).toEqual(['true'])
    expect(valuesOf(files, key, { modes: { [at('.env')]: 0o100600, [at('.env.local')]: 0o100400 } })).toEqual(['false'])
  })
  it('nothing when a mode is unknown (and none is open) or there is no env file', () => {
    expect(valuesOf(files, key, { modes: { [at('.env')]: 0o100600 } })).toEqual([])
    expect(valuesOf({}, key)).toEqual([])
  })
})

describe('env.read-denied', () => {
  const key = 'env.read-denied'
  const settings = (deny: string[]): Files => ({ [at('.env')]: 'A=x', [at('.claude/settings.json')]: J({ permissions: { deny } }) })
  it('true when a deny rule covers .env for reading; false when none does', () => {
    expect(valuesOf(settings(['Read(./.env)']), key)).toEqual(['true'])
    expect(valuesOf(settings(['Read(./docs/**)']), key)).toEqual(['false'])
    expect(valuesOf(settings([]), key)).toEqual(['false'])
  })
  it('an Edit rule does not close reading', () => {
    expect(valuesOf(settings(['Edit(./.env)']), key)).toEqual(['false'])
  })
  it('nothing when settings were not read, no env file exists, a rule is unclear or a settings file is unreadable', () => {
    expect(valuesOf({ [at('.env')]: 'A=x' }, key)).toEqual([])
    expect(valuesOf({ [at('.claude/settings.json')]: J({ permissions: { deny: ['Read(./.env)'] } }) }, key)).toEqual([])
    expect(valuesOf(settings(['Read(./.e?v)']), key)).toEqual([])
    expect(valuesOf({ ...settings([]), [at('.claude/settings.local.json')]: { unreadable: 'denied' } }, key)).toEqual([])
  })
})

describe('names of files that sit in the root', () => {
  it('env.production-file-present', () => {
    expect(valuesOf({ [at('.env.production')]: 'A=x' }, 'env.production-file-present')).toEqual(['true'])
    expect(valuesOf({ [at('.env.prod')]: 'A=x' }, 'env.production-file-present')).toEqual(['true'])
    expect(valuesOf({ [at('.env')]: 'A=x' }, 'env.production-file-present')).toEqual(['false'])
  })
  it('env.envrc-present', () => {
    expect(valuesOf({ [at('.envrc')]: 'x' }, 'env.envrc-present')).toEqual(['true'])
    expect(valuesOf({ [at('.env')]: 'A=x' }, 'env.envrc-present')).toEqual(['false'])
  })
  it('env.stray-copy-present', () => {
    for (const n of ['.env.bak', '.env.old', '.env.backup', '.env.save', '.env.orig', '.env.copy', '.env~', '.env.swp']) {
      expect(valuesOf({ [at(n)]: 'A=x' }, 'env.stray-copy-present')).toEqual(['true'])
    }
    expect(valuesOf({ [at('.env')]: 'A=x' }, 'env.stray-copy-present')).toEqual(['false'])
  })
  it('a link is never counted and never read', () => {
    const reads: string[] = []
    const run = (files: Files, key: string): string[] => {
      const i = inputsFrom(files)
      const inner = i.reader
      const reader = {
        ...inner,
        readText: (p: string) => { reads.push(p); return inner.readText(p) },
        listDir: (p: string) => {
          const l = inner.listDir!(p)
          return l.state === 'ok' ? { ...l, entries: l.entries.map((e) => (files[`${p}/${e.name}`] !== undefined && typeof files[`${p}/${e.name}`] === 'object' ? { ...e, kind: 'link' as const } : e)) } : l
        },
      }
      return agentFacts({ ...i, reader }).filter((f) => f.key === key).map((f) => f.value)
    }
    expect(run({ [at('.env.production')]: { symlink: true } }, 'env.production-file-present')).toEqual(['false'])
    expect(run({ [at('.env')]: { symlink: true }, [at('.gitignore')]: '' }, 'env.file-not-ignored')).toEqual(['false'])
    expect(run({ [at('.env')]: { symlink: true } }, 'trust.env-file-sets-codex-home')).toEqual(['false'])
    expect(reads).not.toContain(at('.env'))
  })
  it('nothing when the root cannot be listed', () => {
    expect(valuesOf({}, 'env.envrc-present')).toEqual([])
  })
})

describe('env.file-in-served-folder', () => {
  const key = 'env.file-in-served-folder'
  it('true when a real env file sits in a served folder; false otherwise', () => {
    expect(valuesOf({ [at('public/.env')]: 'A=x' }, key)).toEqual(['true'])
    expect(valuesOf({ [at('dist/.env.production')]: 'A=x' }, key)).toEqual(['true'])
    expect(valuesOf({ [at('public/index.html')]: 'x', [at('.env')]: 'A=x' }, key)).toEqual(['false'])
    expect(valuesOf({ [at('static/.env.example')]: 'A=x' }, key)).toEqual(['false'])
  })
  it('nothing when a served folder cannot be listed', () => {
    const i = inputsFrom({ [at('public/a.txt')]: 'x', [at('.env')]: 'A=x' })
    const inner = i.reader
    const reader = { ...inner, listDir: (p: string) => (p === at('public') ? { state: 'unreadable' as const, why: 'denied' } : inner.listDir!(p)) }
    expect(agentFacts({ ...i, reader }).filter((f) => f.key === key)).toEqual([])
  })
})

describe('env.key-beside-ciphertext', () => {
  const key = 'env.key-beside-ciphertext'
  it('true for an encrypted file next to its key file, or a dotenvx style file', () => {
    expect(valuesOf({ [at('.env.vault')]: 'x', [at('.env.me')]: 'x' }, key)).toEqual(['true'])
    expect(valuesOf({ [at('.env.enc')]: 'x', [at('.env.keys')]: 'x' }, key)).toEqual(['true'])
    expect(valuesOf({ [at('.env')]: 'DOTENV_PUBLIC_KEY=x', [at('.env.keys')]: 'x' }, key)).toEqual(['true'])
  })
  it('false when only one of the two is there', () => {
    expect(valuesOf({ [at('.env.vault')]: 'x' }, key)).toEqual(['false'])
    expect(valuesOf({ [at('.env.keys')]: 'x', [at('.env')]: 'A=x' }, key)).toEqual(['false'])
  })
  it('nothing when a key file sits there and an env file could not be read', () => {
    expect(valuesOf({ [at('.env.keys')]: 'x', [at('.env')]: { unreadable: 'denied' } }, key)).toEqual([])
  })
})

describe('trust.env-file-sets-codex-home', () => {
  const key = 'trust.env-file-sets-codex-home'
  it('true when a real env file names CODEX_HOME; false when files are read without it or there is none', () => {
    expect(valuesOf({ [at('.env')]: 'export CODEX_HOME=x' }, key)).toEqual(['true'])
    expect(valuesOf({ [at('.env.local')]: 'OTHER=x\n# CODEX_HOME=x' }, key)).toEqual(['false'])
    expect(valuesOf({ [at('.env.example')]: 'CODEX_HOME=x' }, key)).toEqual(['false'])
  })
  it('nothing when an env file could not be read and no hit was seen', () => {
    expect(valuesOf({ [at('.env')]: { unreadable: 'denied' } }, key)).toEqual([])
  })
})

describe('values never leave the file', () => {
  it('no fact carries a value from an env file, and a pasted token in the name spot is never echoed', () => {
    const files: Files = {
      [at('.env')]: 'NEXT_PUBLIC_API_SECRET=valuemarker1\nPLAIN=valuemarker2\nsk_made_up_token_0123456789_abcdefghijklmnopqrstuvwxyz_marker3=x',
      [at('.gitignore')]: 'nothing\n',
    }
    const text = J(agentFacts(inputsFrom(files, { modes: { [at('.env')]: 0o100644 } })).filter((f) => f.key.startsWith('env.') || f.key === 'trust.env-file-sets-codex-home'))
    expect(text).not.toMatch(/valuemarker|marker3|PLAIN|NEXT_PUBLIC_API/)
  })
})
