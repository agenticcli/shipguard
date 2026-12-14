/** Env layout, shell start-up exports, build files and workflow secret use: planted bad and good text, edge cases. All text is made up. */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { composeTypesSecret, dockerfileTypesSecret } from '../../../../src/modules/agent-card/facts/code/build-files.js'
import { exposesSecretInRun, hasUnpinnedAction, tokenScopeBroad } from '../../../../src/modules/agent-card/facts/code/env-ci.js'
import { looksLikeKey } from '../../../../src/modules/agent-card/facts/code/env-layout.js'
import { exportsTypedSecret } from '../../../../src/modules/agent-card/facts/code/rc-files.js'
import { HOME, PROJECT } from '../fixtures.js'
import { inputsFrom, type Files } from './helpers.js'

const values = (files: Files, key: string, homeRead = true): string[] => agentFacts(inputsFrom(files, { homeRead })).filter((f) => f.key === key).map((f) => f.value)

describe('shell start-up exports', () => {
  it('flags a typed-in secret, clears references, commands and plain settings', () => {
    expect(exportsTypedSecret('export ZZ_API_TOKEN=zzzz9999zzzz9999zzzz')).toBe(true)
    expect(exportsTypedSecret('export ZZ_PASSWORD="hunter22hunter22"')).toBe(true)
    expect(exportsTypedSecret('export ZZ_API_TOKEN="$(zz-get)"')).toBe(false)
    expect(exportsTypedSecret('export ZZ_API_TOKEN=$OTHER')).toBe(false)
    expect(exportsTypedSecret('export ZZ_API_TOKEN=')).toBe(false)
    expect(exportsTypedSecret('export ZZ_MODE=fast')).toBe(false)
    expect(exportsTypedSecret('# export ZZ_API_TOKEN=zzzz9999')).toBe(false)
  })
  it('says nothing without the home yes, and nothing when no start-up file was found', () => {
    const bashrc = { [`${HOME}/.bashrc`]: 'export ZZ_API_TOKEN=zzzz9999zzzz9999zzzz\n' }
    expect(values(bashrc, 'env.rc-secret-export', false)).toEqual([])
    expect(values(bashrc, 'env.rc-secret-export')).toEqual(['true'])
    // Nothing was read, so nothing is said (a fish or other-shell user has no file here).
    expect(values({}, 'env.rc-secret-export')).toEqual([])
    // One file read and clean is followed.
    expect(values({ [`${HOME}/.profile`]: 'export ZZ_MODE=fast\n' }, 'env.rc-secret-export')).toEqual(['false'])
    expect(values({ [`${HOME}/.zshrc`]: { unreadable: 'denied' } }, 'env.rc-secret-export')).toEqual([])
  })
})

describe('build files', () => {
  it('Dockerfile: typed-in ARG or ENV secrets only', () => {
    expect(dockerfileTypesSecret('ENV ZZ_SECRET_KEY=zzzz9999zzzz9999')).toBe(true)
    expect(dockerfileTypesSecret('ENV ZZ_PASSWORD hunter22hunter22')).toBe(true)
    expect(dockerfileTypesSecret('ARG ZZ_TOKEN=zzzz9999zzzz9999')).toBe(true)
    expect(dockerfileTypesSecret('ARG ZZ_TOKEN')).toBe(false)
    expect(dockerfileTypesSecret('ENV ZZ_MODE=fast')).toBe(false)
    expect(dockerfileTypesSecret('ENV ZZ_TOKEN=${ZZ_TOKEN}')).toBe(false)
    expect(dockerfileTypesSecret('RUN --mount=type=secret,id=zz true')).toBe(false)
  })
  it('Compose: environment entries in both forms', () => {
    expect(composeTypesSecret('services:\n  a:\n    environment:\n      - ZZ_PASSWORD=zzzz9999zzzz\n')).toBe(true)
    expect(composeTypesSecret('services:\n  a:\n    environment:\n      ZZ_API_KEY: zzzz9999zzzz\n')).toBe(true)
    expect(composeTypesSecret('services:\n  a:\n    environment:\n      - ZZ_PASSWORD=${ZZ_PASSWORD}\n')).toBe(false)
    expect(composeTypesSecret('services:\n  a:\n    image: zz\n    labels:\n      ZZ_API_KEY: zzzz9999\n')).toBe(false)
  })
  it('gives the fact from the project files', () => {
    expect(values({ [`${PROJECT}/Dockerfile`]: 'ENV ZZ_SECRET_KEY=zzzz9999zzzz9999\n' }, 'env.build-file-secret-literal')).toEqual(['true'])
    expect(values({ [`${PROJECT}/Dockerfile`]: 'FROM scratch\n' }, 'env.build-file-secret-literal')).toEqual(['false'])
    expect(values({ [`${PROJECT}/Dockerfile`]: { unreadable: 'denied' } }, 'env.build-file-secret-literal')).toEqual([])
  })
})

describe('workflow secret use', () => {
  it('flags echoed, flag-passed and env-file-written secrets; clears mapped ones', () => {
    expect(exposesSecretInRun('run: echo "${{ secrets.ZZ }}"')).toBe(true)
    expect(exposesSecretInRun('      curl --header=x --token ${{ secrets.ZZ }} https://zz.test')).toBe(true)
    expect(exposesSecretInRun('run: echo "A=${{ secrets.ZZ }}" >> $GITHUB_ENV')).toBe(true)
    expect(exposesSecretInRun('        env:\n          ZZ: ${{ secrets.ZZ }}')).toBe(false)
    expect(exposesSecretInRun('        with:\n          token: ${{ secrets.ZZ }}')).toBe(false)
    expect(exposesSecretInRun('run: echo hello')).toBe(false)
  })
  it('flags actions not pinned to a full hash; skips local and image refs', () => {
    expect(hasUnpinnedAction('      - uses: acme/zz@v2')).toBe(true)
    expect(hasUnpinnedAction('      - uses: acme/zz')).toBe(true)
    expect(hasUnpinnedAction('      - uses: acme/zz@0123456789abcdef0123456789abcdef01234567')).toBe(false)
    expect(hasUnpinnedAction('      - uses: ./local')).toBe(false)
    expect(hasUnpinnedAction('      - uses: docker://zz:1')).toBe(false)
  })
  it('flags a missing or write-all permissions line', () => {
    expect(tokenScopeBroad('on: push\njobs: {}')).toBe(true)
    expect(tokenScopeBroad('permissions: write-all\n')).toBe(true)
    expect(tokenScopeBroad('permissions:\n  contents: read\n')).toBe(false)
  })
  it('gives no fact without workflow files', () => {
    expect(values({}, 'env.workflow-action-not-pinned')).toEqual([])
  })
})

describe('layers, key helper, root names', () => {
  it('same name with different values in two layers', () => {
    const f = (a: string, b: string): Files => ({
      [`${PROJECT}/.claude/settings.json`]: JSON.stringify({ env: { ZZ: a } }),
      [`${HOME}/.claude/settings.json`]: JSON.stringify({ env: { ZZ: b } }),
    })
    expect(values(f('1', '2'), 'env.same-name-different-value-in-layers')).toEqual(['true'])
    expect(values(f('1', '1'), 'env.same-name-different-value-in-layers')).toEqual(['false'])
  })
  it('a key helper that is a key, not a command', () => {
    expect(looksLikeKey('zzzz9999zzzz9999zzzz9999zzzz9999')).toBe(true)
    expect(looksLikeKey('/usr/local/bin/zz-fetch-key')).toBe(false)
    expect(looksLikeKey('zz-fetch-key --user me')).toBe(false)
    const h = (v: string): Files => ({ [`${HOME}/.claude/settings.json`]: JSON.stringify({ apiKeyHelper: v }) })
    expect(values(h('zzzz9999zzzz9999zzzz9999zzzz9999'), 'key.api-key-helper-literal')).toEqual(['true'])
    expect(values(h('~/bin/zz-key'), 'key.api-key-helper-literal')).toEqual(['false'])
  })
  it('example, secret-manager and note names (case-insensitive); nothing opened', () => {
    const root = (name: string): Files => ({ [`${PROJECT}/${name}`]: 'x' })
    expect(values(root('.env.example'), 'env.example-file-present')).toEqual(['true'])
    expect(values(root('.env.local.sample'), 'env.example-file-present')).toEqual(['true'])
    expect(values(root('.env'), 'env.example-file-present')).toEqual(['false'])
    expect(values(root('.sops.yaml'), 'env.secret-manager-config-present')).toEqual(['true'])
    expect(values(root('SECRETS.md'), 'env.inventory-note-present')).toEqual(['true'])
    expect(values(root('README.md'), 'env.inventory-note-present')).toEqual(['false'])
  })
})
