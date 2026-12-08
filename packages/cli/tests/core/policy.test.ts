import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadPolicy, createPolicyFile, createShipguardDir, DEFAULT_POLICY } from '../../src/core/policy.js'

const tempDirs: string[] = []

function mkTemp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'shipguard-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup errors
    }
  }
})

describe('loadPolicy', () => {
  it('returns defaults when no policy file exists', async () => {
    const dir = mkTemp()
    const policy = await loadPolicy(dir)
    expect(policy.version).toBe(1)
    expect(policy.project.name).toBe('my-app')
    expect(policy.block).toContain('exposed_env')
    expect(policy.warn).toContain('missing_error_handling')
  })

  it('parses valid YAML policy file', async () => {
    const dir = mkTemp()
    const yaml = `version: 1\nproject:\n  name: test-app\n  framework: next\n  risk_profile: strict\nscan:\n  changed_files_only: false\n  generate_report: false\nblock: []\nwarn: []\nignore:\n  paths: []\nreport:\n  output: .shipguard/reports/latest.md\n  format: markdown\n`
    writeFileSync(join(dir, 'shipguard.policy.yml'), yaml, 'utf-8')
    const policy = await loadPolicy(dir)
    expect(policy.project.name).toBe('test-app')
    expect(policy.project.framework).toBe('next')
    expect(policy.scan.changed_files_only).toBe(false)
  })

  it('throws on invalid YAML', async () => {
    const dir = mkTemp()
    writeFileSync(join(dir, 'shipguard.policy.yml'), ': invalid: yaml: [{{', 'utf-8')
    await expect(loadPolicy(dir)).rejects.toThrow('Invalid policy file')
  })
})

describe('the 0.15 stop list', () => {
  it('stops only on a real key: exposed_env and hardcoded_secret', () => {
    expect(DEFAULT_POLICY.block).toEqual(['exposed_env', 'hardcoded_secret'])
  })

  it('the five ids that used to stop are reported (listed under warn) and are in no stop list', () => {
    for (const id of ['public_admin_route', 'auth_route_without_guard', 'payment_webhook_without_signature_check', 'destructive_migration', 'unsafe_deployment_config']) {
      expect(DEFAULT_POLICY.block).not.toContain(id)
      expect(DEFAULT_POLICY.warn).toContain(id)
    }
  })

  it('init and ignore write the new list: createPolicyFile writes the default block list', async () => {
    const dir = mkTemp()
    await createPolicyFile(dir)
    const loaded = await loadPolicy(dir)
    expect(loaded.block).toEqual(['exposed_env', 'hardcoded_secret'])
    expect(readFileSync(join(dir, 'shipguard.policy.yml'), 'utf-8')).toMatch(/^block:\n {2}- exposed_env\n {2}- hardcoded_secret\nwarn:/m)
  })
})

describe('createPolicyFile', () => {
  it('creates the policy file and returns true', async () => {
    const dir = mkTemp()
    const result = await createPolicyFile(dir)
    expect(result).toBe(true)
    expect(existsSync(join(dir, 'shipguard.policy.yml'))).toBe(true)
    const content = readFileSync(join(dir, 'shipguard.policy.yml'), 'utf-8')
    expect(content).toContain('version: 1')
  })

  it('returns false if file already exists', async () => {
    const dir = mkTemp()
    await createPolicyFile(dir)
    const result = await createPolicyFile(dir)
    expect(result).toBe(false)
  })
})

describe('createShipguardDir', () => {
  it('creates the .shipguard/reports directory', async () => {
    const dir = mkTemp()
    await createShipguardDir(dir)
    expect(existsSync(join(dir, '.shipguard', 'reports'))).toBe(true)
  })

  it('does not throw if directory already exists', async () => {
    const dir = mkTemp()
    await createShipguardDir(dir)
    await expect(createShipguardDir(dir)).resolves.toBeUndefined()
  })
})

describe('an existing policy file with the block list of an earlier default (0.15)', () => {
  // The whole policy file as 0.13.3 `init` wrote it (the block list is what matters).
  const OLD = ['exposed_env', 'hardcoded_secret', 'public_admin_route', 'auth_route_without_guard', 'payment_webhook_without_signature_check', 'destructive_migration', 'unsafe_deployment_config']
  const NEW = ['exposed_env', 'hardcoded_secret']
  const file = (block: string[], extra = ''): string => {
    const items = block.map((b) => `  - ${b}`).join('\n')
    return `version: 1\nproject:\n  name: app\n  framework: auto\n  risk_profile: standard\nscan:\n  changed_files_only: true\n  generate_report: true\nblock:${block.length ? '\n' + items : ' []'}${extra}\nwarn:\n  - missing_error_handling\nignore:\n  paths:\n    - node_modules/**\n`
  }
  const load = async (text: string): Promise<{ block: string[]; warnings: string[] }> => {
    vi.resetModules() // the one-line notice is printed once per process: start each case fresh
    const { logger } = await import('../../src/utils/logger.js')
    const warnings: string[] = []
    const spy = vi.spyOn(logger, 'warn').mockImplementation((m: string) => { warnings.push(String(m)) })
    const { loadPolicy: load2 } = await import('../../src/core/policy.js')
    const dir = mkTemp()
    writeFileSync(join(dir, 'shipguard.policy.yml'), text, 'utf-8')
    try {
      return { block: (await load2(dir)).block, warnings }
    } finally {
      spy.mockRestore()
    }
  }

  it('a list exactly equal to the 0.13.3 default gets the new list and ONE line that says so and how to keep the old stops', async () => {
    const r = await load(file(OLD))
    expect(r.block).toEqual(NEW)
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0]).toContain('0.13 and earlier')
    expect(r.warnings[0]).toContain('# keep')
    expect(r.warnings[0]).not.toContain('\n')
  })

  it('one id removed: honored as written, no line', async () => {
    const r = await load(file(OLD.filter((x) => x !== 'unsafe_deployment_config')))
    expect(r.block).toEqual(OLD.filter((x) => x !== 'unsafe_deployment_config'))
    expect(r.warnings).toEqual([])
  })

  it('one id added: honored as written, no line', async () => {
    const r = await load(file([...OLD, 'missing_rate_limit']))
    expect(r.block).toEqual([...OLD, 'missing_rate_limit'])
    expect(r.warnings).toEqual([])
  })

  it('the same ids in another order are the user\'s own list: honored', async () => {
    const r = await load(file([...OLD].reverse()))
    expect(r.block).toEqual([...OLD].reverse())
    expect(r.warnings).toEqual([])
  })

  it('the old list with a "# keep" mark is kept: honored, no line', async () => {
    for (const mark of [' # keep', ' # keep: these stops are on purpose']) {
      const r = await load(file(OLD, '').replace('block:\n', `block:${mark}\n`))
      expect(r.block, mark).toEqual(OLD)
      expect(r.warnings, mark).toEqual([])
    }
    const onItem = file(OLD).replace('  - destructive_migration', '  - destructive_migration # keep')
    expect((await load(onItem)).block).toEqual(OLD)
  })

  it('a "# keep" elsewhere in the file does not keep the list', async () => {
    const r = await load(file(OLD) + '# keep\n')
    expect(r.block).toEqual(NEW)
  })

  it('an empty list and a file without a block list are honored / defaulted as before', async () => {
    expect((await load(file([]))).block).toEqual([])
    expect((await load('version: 1\n')).block).toEqual(NEW)
  })

  it('a BOM-prefixed file byte-equal to the 0.13.3 default migrates like the plain one; a BOM does not hide a # keep mark', async () => {
    const bom = '\uFEFF'
    const plain = await load(file(OLD))
    const withBom = await load(bom + file(OLD))
    expect(withBom.block).toEqual(NEW)
    expect(withBom.block).toEqual(plain.block)
    expect(withBom.warnings).toHaveLength(1)
    // block: as the very first line, with the mark on it, behind a BOM
    const first = `${bom}block: # keep\n${OLD.map((b) => `  - ${b}`).join('\n')}\nversion: 1\n`
    const kept = await load(first)
    expect(kept.block).toEqual(OLD)
    expect(kept.warnings).toEqual([])
    // the same file without the mark migrates even when block: is the first line
    expect((await load(`${bom}block:\n${OLD.map((b) => `  - ${b}`).join('\n')}\nversion: 1\n`)).block).toEqual(NEW)
  })

  it('the file the new init writes is never reported', async () => {
    const dir = mkTemp()
    await createPolicyFile(dir)
    const text = readFileSync(join(dir, 'shipguard.policy.yml'), 'utf-8')
    const r = await load(text)
    expect(r.block).toEqual(NEW)
    expect(r.warnings).toEqual([])
  })
})
