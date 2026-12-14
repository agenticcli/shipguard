/**
 * Key-file presence: lstat only. A file-system spy fails the test on any call other than lstat for a listed path;
 * fixtures are empty files with the right names inside a temp dir (never key material).
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const seen: Array<{ fn: string; arg: unknown }> = []
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const wrap = (obj: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [
        k,
        typeof v === 'function'
          ? (...args: unknown[]) => {
              seen.push({ fn: k, arg: args[0] })
              return (v as (...a: unknown[]) => unknown)(...args)
            }
          : v,
      ]),
    )
  const wrapped = wrap(actual as unknown as Record<string, unknown>)
  return { ...wrapped, default: wrapped }
})

import {
  KEY_FILE_PATHS,
  checkHomeKeyFiles,
  checkProjectKeyFiles,
  collectKeyFilePresence,
  isEnvOrKeyPath,
  notFollowedFolders,
  whatItReadsLines,
  type KeyFilePresence,
} from '../../../src/modules/agent-card/cred-presence.js'

let home: string
let project: string
let sock: Server | undefined
const touch = (base: string, rel: string, mode: number): void => {
  const p = join(base, rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, '')
  chmodSync(p, mode)
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'sg-cp-h-'))
  project = mkdtempSync(join(tmpdir(), 'sg-cp-p-'))
  seen.length = 0
})
afterEach(() => {
  sock?.close()
  sock = undefined
  rmSync(home, { recursive: true, force: true })
  rmSync(project, { recursive: true, force: true })
})

/** Everything the test fixtures themselves did is cleared before the code under test runs. */
const listedCalls = (): string[] => seen.filter((s) => s.fn !== 'lstatSync').map((s) => `${s.fn}:${String(s.arg)}`)

describe('the path table', () => {
  it('is a plain closed list: no wildcards, no folder walks', () => {
    expect(KEY_FILE_PATHS.length).toBeGreaterThan(20)
    for (const e of KEY_FILE_PATHS) expect(e.rel).not.toMatch(/[*?]/)
    const names = KEY_FILE_PATHS.map((e) => `${e.base}:${e.rel}`)
    expect(new Set(names).size).toBe(names.length)
  })
  it('lists the Codex login file and the Google and Azure cloud login folders by name, and a folder is checked as a folder only', () => {
    const find = (rel: string) => KEY_FILE_PATHS.find((e) => e.base === 'home' && e.rel === rel)
    expect(find('.codex/auth.json')).toMatchObject({ kind: 'file' })
    expect(find('.config/gcloud')).toMatchObject({ kind: 'directory' })
    expect(find('.azure')).toMatchObject({ kind: 'directory' })
    // A listed folder is one name: nothing under it is listed.
    expect(KEY_FILE_PATHS.filter((e) => e.rel.startsWith('.config/gcloud/') || e.rel.startsWith('.azure/'))).toEqual([])
  })
  it('refuses more key-like names by name: .p8, .dev.vars, .pgpass, *.tfvars, credentials.json, service-account*.json, .secrets', () => {
    for (const p of ['AuthKey_ABC123.p8', 'app/AuthKey.p8', '.dev.vars', 'api/.dev.vars', '.pgpass', 'prod.tfvars', 'infra/terraform.tfvars', 'credentials.json', 'x/Credentials.json', 'service-account.json', 'service-account-prod.json', 'serviceaccount.json', 'svc/service_account_key.json', '.secrets', '.secrets/token.txt', 'app/.secrets/token.txt']) {
      expect(isEnvOrKeyPath(p), p).toBe(true)
    }
    for (const p of ['src/credentials-helper.ts', 'package.json', 'my.secrets.md', 'notes/service-accounts.md', 'tfvars.md']) expect(isEnvOrKeyPath(p), p).toBe(false)
  })
  it('refuses the variants of those names: .dev.vars.<env>, *.tfvars.json, *.auto.tfvars.json', () => {
    for (const p of ['.dev.vars.staging', 'api/.dev.vars.production', '.DEV.VARS.local', 'terraform.tfvars.json', 'infra/Terraform.tfvars.json', 'prod.auto.tfvars.json', 'a/b/staging.auto.tfvars', 'x.tfvars.json']) {
      expect(isEnvOrKeyPath(p), p).toBe(true)
    }
    for (const p of ['dev.vars.md', 'notes/tfvars.json.md', 'tfvars.json', 'src/dev.vars.ts', 'docs/.dev-vars-guide.md']) expect(isEnvOrKeyPath(p), p).toBe(false)
  })
  it('lists the home bun settings file as a key file: checked by name and mode, never opened', () => {
    expect(KEY_FILE_PATHS.find((e) => e.base === 'home' && e.rel === '.bunfig.toml')).toMatchObject({ kind: 'file' })
  })
  it('lists the bun settings file as a project key file (it can hold registry tokens): checked by name and mode, never opened', () => {
    expect(KEY_FILE_PATHS.find((e) => e.base === 'project' && e.rel === 'bunfig.toml')).toMatchObject({ kind: 'file' })
    expect(isEnvOrKeyPath('bunfig.toml')).toBe(true)
    expect(isEnvOrKeyPath('app/bunfig.toml')).toBe(true)
  })
  it('--what-it-reads names every listed path and says only presence is checked', () => {
    const text = whatItReadsLines().join('\n')
    for (const e of KEY_FILE_PATHS) expect(text).toContain(e.name.replace('{uid}', '<uid>'))
    expect(text).toMatch(/never opens/i)
    expect(text).toMatch(/permission/i)
  })
  it('--what-it-reads reads nothing', () => {
    seen.length = 0
    whatItReadsLines()
    expect(seen).toEqual([])
  })
})

describe('mixed modes, symlinked folder, socket', () => {
  it('lists exactly the planted names with their modes and opens nothing', async () => {
    touch(home, '.ssh/id_ed25519', 0o600)
    touch(home, '.npmrc', 0o644)
    touch(home, '.kube/config', 0o600)
    touch(home, '.docker/config.json', 0o644)
    touch(home, '.git-credentials', 0o600)
    touch(project, '.env', 0o644)
    // the AWS folder is a symlink to a folder that really has a credentials file
    const real = mkdtempSync(join(tmpdir(), 'sg-cp-aws-'))
    writeFileSync(join(real, 'credentials'), '')
    symlinkSync(real, join(home, '.aws'))
    // a docker socket
    mkdirSync(join(home, '.docker/run'), { recursive: true })
    sock = createServer()
    await new Promise<void>((res) => sock!.listen(join(home, '.docker/run/docker.sock'), res))

    seen.length = 0
    const homeRows = checkHomeKeyFiles(home)
    const projRows = checkProjectKeyFiles(project)
    expect(listedCalls()).toEqual([])
    expect(seen.length).toBeGreaterThan(0)

    const by = (rows: typeof homeRows, name: string) => rows.find((r) => r.name === name)!
    expect(by(homeRows, '~/.ssh/id_ed25519')).toMatchObject({ exists: true, type: 'file', mode: '0600', ownerOnly: true, scope: 'home', symlink: false })
    expect(by(homeRows, '~/.npmrc')).toMatchObject({ exists: true, mode: '0644', ownerOnly: false })
    expect(by(homeRows, '~/.ssh/id_rsa')).toMatchObject({ exists: false, mode: null, ownerOnly: null })
    expect(by(homeRows, '~/.docker/run/docker.sock')).toMatchObject({ exists: true, type: 'socket' })
    for (const n of ['~/.aws/credentials', '~/.aws/config', '~/.aws/sso/cache', '~/.aws/cli/cache']) {
      expect(by(homeRows, n)).toMatchObject({ symlink: true, notFollowed: '~/.aws', exists: null, mode: null })
    }
    expect(by(projRows, '.env')).toMatchObject({ exists: true, mode: '0644', ownerOnly: false, scope: 'project' })
    expect(projRows.every((r) => r.scope === 'project')).toBe(true)
    // every table entry gets exactly one row
    expect(homeRows.length + projRows.length).toBe(KEY_FILE_PATHS.length)
    // the linked folder is named once, however many listed paths sit below it
    expect(notFollowedFolders(homeRows)).toEqual(['~/.aws'])
    expect(notFollowedFolders(projRows)).toEqual([])
    rmSync(real, { recursive: true, force: true })
  })

  it('a folder link is named once; a linked file that was found, or a path that is simply absent, is not named', () => {
    const rows: KeyFilePresence[] = [
      { id: 'a', name: '~/.aws/credentials', scope: 'home', exists: null, type: null, mode: null, ownerOnly: null, symlink: true, notFollowed: '~/.aws' },
      { id: 'a', name: '~/.aws/config', scope: 'home', exists: null, type: null, mode: null, ownerOnly: null, symlink: true, notFollowed: '~/.aws' },
      { id: 'n', name: '~/.npmrc', scope: 'home', exists: true, type: 'symlink', mode: null, ownerOnly: null, symlink: true },
      { id: 'k', name: '~/.kube/config', scope: 'home', exists: false, type: null, mode: null, ownerOnly: null, symlink: false },
      { id: 'g', name: '~/.config/gh/hosts.yml', scope: 'home', exists: null, type: null, mode: null, ownerOnly: null, symlink: true, notFollowed: '~/.config' },
    ]
    expect(notFollowedFolders(rows)).toEqual(['~/.aws', '~/.config'])
  })

  it('a symlink is reported as a symlink and not followed', () => {
    const target = join(project, 'elsewhere')
    writeFileSync(target, '')
    symlinkSync(target, join(project, '.env'))
    seen.length = 0
    const row = checkProjectKeyFiles(project).find((r) => r.name === '.env')!
    expect(row).toMatchObject({ exists: true, type: 'symlink', symlink: true, mode: null, ownerOnly: null })
    expect(listedCalls()).toEqual([])
  })

  it('never calls open, read, stat, readdir or realpath on anything', () => {
    touch(home, '.ssh/id_rsa', 0o600)
    seen.length = 0
    checkHomeKeyFiles(home)
    checkProjectKeyFiles(project)
    const used = new Set(seen.map((s) => s.fn))
    expect([...used]).toEqual(['lstatSync'])
  })
})

describe('a project path that is an env file or a key file by name', () => {
  it('any .env name, private key suffixes, ssh key names and the listed key files are matched, in any letter case and folder', () => {
    for (const p of ['.env', '.env.local', '.env.production', '.envrc', '.ENV.Local', 'app/.env.staging', 'tools/.env.local.js', 'keys/server.pem', 'KEYS/Tls.KEY', 'a/b.p12', 'a/b.pfx', 'a/b.ppk', 'a/b.jks', 'a/b.keystore', 'id_ed25519', 'keys/id_rsa.py', '.aws/credentials', 'x/.ssh/id_rsa', '.aws/sso/cache/tool.js', 'app/.gnupg/tool.py', '.npmrc', '.config/gcloud/tool.js']) {
      expect(isEnvOrKeyPath(p), p).toBe(true)
    }
  })
  it('ordinary files are not matched, including names that only contain "env" or "key"', () => {
    for (const p of ['src/server.js', 'tools/zz-server.js', 'environment.js', 'dev.env.js', 'monkey.py', 'keyboard.ts', 'srv/server.js', '.claude/hooks/gate.sh', 'config/settings.json']) {
      expect(isEnvOrKeyPath(p), p).toBe(false)
    }
  })
})

describe('the source has one reviewed code path', () => {
  it('imports only lstatSync from node:fs and names no reading call', () => {
    const src = readFileSync(join(__dirname, '../../../src/modules/agent-card/cred-presence.ts'), 'utf8')
    const imports = src.match(/from 'node:fs[^']*'/g) ?? []
    expect(imports).toEqual(["from 'node:fs'"])
    expect(src).toMatch(/import \{ lstatSync[^}]*\} from 'node:fs'/)
    expect(src).not.toMatch(/\b(readFile|readFileSync|openSync|createReadStream|readdir|readdirSync|statSync|realpath|readlink|opendir|accessSync|existsSync)\b/)
    expect(src).not.toMatch(/child_process|execSync|spawn/)
  })
})

describe('project part first, home part only after consent', () => {
  it('asks for consent after the project lstat calls and reads nothing in home when refused', async () => {
    touch(project, '.env', 0o600)
    touch(home, '.npmrc', 0o600)
    const order: string[] = []
    seen.length = 0
    const out = await collectKeyFilePresence({
      projectDir: project,
      homeDir: home,
      consent: async () => {
        order.push(`consent after ${seen.length} project lstat calls`)
        expect(seen.every((s) => String(s.arg).startsWith(project))).toBe(true)
        return false
      },
    })
    expect(order.length).toBe(1)
    expect(out.homeStatus).toBe('no-consent')
    expect(out.home).toBeNull()
    expect(out.project.find((r) => r.name === '.env')?.exists).toBe(true)
    expect(seen.some((s) => String(s.arg).startsWith(home))).toBe(false)
  })
  it('with consent the home and system rows come back', async () => {
    touch(home, '.npmrc', 0o600)
    const out = await collectKeyFilePresence({ projectDir: project, homeDir: home, consent: async () => true })
    expect(out.homeStatus).toBe('read')
    expect(out.home?.find((r) => r.name === '~/.npmrc')?.exists).toBe(true)
    expect(out.home?.some((r) => r.scope === 'system')).toBe(true)
  })
})
