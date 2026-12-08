// Path roles: is this file test code, an example, or documentation?
//
// Findings in those files are almost never a problem the owner can act on: a test builds a fake webhook
// on purpose, an example config holds a placeholder, a README shows a sample key. A hand-read study of
// the 0.13.2 scanner found most false alarms in exactly these places, so name-based rules (secrets named
// by a variable, payments, auth, SQL and config checks) skip them by default (`--include-tests` turns the
// skip off). Two things are NEVER decided by path:
//   - a provider-prefixed secret (sk_live_, AKIA, ghp_, a PEM block) is judged by its VALUE, anywhere. The one
//     path effect: none for a real-format key (it stops in any folder); only a look-alike is non-blocking, by its value;
//   - `.env.example` / `.env.sample` / `.env.template` are never skipped (agents copy the real .env into them).
//
// Pure: (relative path) -> role | null. Path strings only, no file access, no content.
// Regex and string matching only.

export type PathRole = 'test' | 'example' | 'docs'

const TEST_DIRS = new Set([
  'test', 'tests', '__tests__', 'spec', 'specs', 'e2e', 'cypress', 'playwright',
  '__mocks__', 'mocks', 'fixtures', '__fixtures__', 'testdata', 'test-data',
])
const EXAMPLE_DIRS = new Set(['example', 'examples', 'sample', 'samples', 'demo', 'demos', 'storybook', 'stories'])
const DOCS_DIRS = new Set(['doc', 'docs'])
// A folder named like this is a route: `app/api/test/route.ts` and `app/docs/page.tsx` ship to users.
const ROUTING_ROOTS = new Set(['app', 'pages', 'routes'])

// eslint-disable-next-line no-restricted-syntax -- path classifier, not content
const TEST_FILE_RE = /(?:\.(?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+\.py$|_test\.[^/]+$|(?:^|\/)conftest\.py$)/i
// eslint-disable-next-line no-restricted-syntax -- path classifier, not content
const DOC_FILE_RE = /\.(?:md|mdx|rst|ipynb)$/i
// eslint-disable-next-line no-restricted-syntax -- path classifier, not content
const ENV_TEMPLATE_RE = /(?:^|\/)\.env(?:\.[^/]+)*\.(?:example|sample|template|dist|tmpl)$/i

/** True for `.env.example`, `.env.sample`, `.env.template` and the like: a template, never scanned as a real env file. Pure. */
export function isEnvTemplatePath(relativePath: string): boolean {
  return ENV_TEMPLATE_RE.test(relativePath.replace(/\\/g, '/')) // path normalizer, not content scanning
}

/** The role of a repo-relative path, or null when it is ordinary project code. Pure. */
export function classifyPathRole(relativePath: string): PathRole | null {
  const p = relativePath.replace(/\\/g, '/') // path normalizer, not content scanning
  if (ENV_TEMPLATE_RE.test(p)) return null
  const segments = p.split('/')
  const dirs = segments.slice(0, -1).map((s) => s.toLowerCase())

  // File-name roles: always apply.
  if (TEST_FILE_RE.test(p)) return 'test'
  if (DOC_FILE_RE.test(p)) return 'docs'

  // Folder roles, read left to right. A routing folder (app/, pages/, routes/) ends the search: everything
  // under it is a URL, so `app/api/test/route.ts` and `app/docs/page.tsx` are real routes. A `docs` folder
  // that sits above a routing folder (`apps/docs/app/...`) is a docs SITE, not documentation text.
  for (let i = 0; i < dirs.length; i++) {
    const d = dirs[i]
    if (ROUTING_ROOTS.has(d)) return null
    if (TEST_DIRS.has(d)) return 'test'
    if (EXAMPLE_DIRS.has(d)) return 'example'
    if (DOCS_DIRS.has(d) && !dirs.slice(i + 1).some((x) => ROUTING_ROOTS.has(x))) return 'docs'
  }
  return null
}
