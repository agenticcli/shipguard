import { describe, expect, it } from 'vitest'
import { classifyPathRole } from '../../src/core/path-role.js'

describe('classifyPathRole', () => {
  it('skips test, example and docs paths', () => {
    const roles: Array<[string, string]> = [
      ['tests/helpers/auth.ts', 'test'],
      ['src/a.test.ts', 'test'],
      ['src/a.spec.tsx', 'test'],
      ['conftest.py', 'test'],
      ['pkg/test_webhooks.py', 'test'],
      ['pkg/webhooks_test.go', 'test'],
      ['e2e/db.helper.ts', 'test'],
      ['src/__mocks__/stripe.ts', 'test'],
      ['cypress/support/commands.ts', 'test'],
      ['packages/api/tests/x.ts', 'test'],
      ['examples/basic/server.ts', 'example'],
      ['samples/config.ts', 'example'],
      ['docs/setup.md', 'docs'],
      ['README.md', 'docs'],
      ['guide/intro.mdx', 'docs'],
      ['notebooks/demo.ipynb', 'docs'],
    ]
    for (const [path, role] of roles) expect(classifyPathRole(path), path).toBe(role)
  })

  it('never skips real project code, routing folders or env templates', () => {
    const scanned = [
      'src/testing-library-wrapper.ts',
      'src/contest/index.ts',
      'src/latest/handler.ts',
      'app/api/stripe/webhook/route.ts',
      'app/api/test/route.ts',
      'pages/api/test.ts',
      'app/docs/page.tsx',
      'app/(app)/examples/page.tsx',
      'src/app/demo/route.ts',
      'apps/docs/app/page.tsx',
      'src/routes/test/index.ts',
      'templates/email/welcome.html',
      'src/server.ts',
      '.env.example',
      '.env.sample',
      'config/.env.template',
      '.env.local.example',
    ]
    for (const path of scanned) expect(classifyPathRole(path), path).toBeNull()
  })

  it('normalizes backslashes', () => {
    expect(classifyPathRole('tests\\helpers\\auth.ts')).toBe('test')
  })
})
