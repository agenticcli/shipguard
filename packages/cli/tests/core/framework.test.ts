import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PYTHON_STACKS_ON, detectFramework, detectFrameworks } from '../../src/core/framework.js';

const BASE = join(tmpdir(), 'fw-test-' + process.pid);

function writePackageJson(dir: string, deps: Record<string, string>) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: deps }));
}

function createTempProject(deps: Record<string, string> = {}, devDeps: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'sg-fw-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'test',
    dependencies: deps,
    devDependencies: devDeps,
  }));
  return dir;
}

beforeEach(() => mkdirSync(BASE, { recursive: true }));
afterEach(() => rmSync(BASE, { recursive: true, force: true }));

describe('detectFramework', () => {
  it('detects nextjs and extracts version', () => {
    const dir = join(BASE, 'next');
    writePackageJson(dir, { next: '^14.2.0' });
    expect(detectFramework(dir)).toEqual({ framework: 'nextjs', version: '14.2.0' });
  });

  it('detects express', () => {
    const dir = join(BASE, 'express');
    writePackageJson(dir, { express: '^4.18.0' });
    expect(detectFramework(dir)).toEqual({ framework: 'express', version: '4.18.0' });
  });

  it('does not detect stacks that have no rule of their own (fastify, drizzle)', () => {
    const dir = join(BASE, 'fastify');
    writePackageJson(dir, { fastify: '^4.0.0', 'drizzle-orm': '^0.30.0' });
    expect(detectFramework(dir)).toEqual({ framework: 'generic' });
  });

  it('returns generic when no known framework found', () => {
    const dir = join(BASE, 'generic');
    writePackageJson(dir, { lodash: '^4.0.0' });
    expect(detectFramework(dir)).toEqual({ framework: 'generic' });
  });

  it('returns generic when no package.json exists', () => {
    const dir = join(BASE, 'empty');
    mkdirSync(dir, { recursive: true });
    expect(detectFramework(dir)).toEqual({ framework: 'generic' });
  });
});

describe('detectFrameworks', () => {
  it('detects Next.js', () => {
    const dir = createTempProject({ next: '^15.2.3' });
    const result = detectFrameworks(dir);
    expect(result.frameworks).toContainEqual({ name: 'nextjs', version: '15.2.3' });
    rmSync(dir, { recursive: true });
  });

  it('detects multiple frameworks (Next.js + Prisma)', () => {
    const dir = createTempProject({ next: '^15.0.0', '@prisma/client': '^5.1.0' });
    const result = detectFrameworks(dir);
    expect(result.frameworks.length).toBeGreaterThanOrEqual(2);
    expect(result.frameworks.map(f => f.name)).toContain('nextjs');
    expect(result.frameworks.map(f => f.name)).toContain('prisma');
    rmSync(dir, { recursive: true });
  });

  it('returns generic for no-framework project', () => {
    const dir = createTempProject({ lodash: '^4.0.0' });
    const result = detectFrameworks(dir);
    expect(result.frameworks).toEqual([{ name: 'generic' }]);
    rmSync(dir, { recursive: true });
  });

  it('returns generic for directory without package.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sg-fw-'));
    const result = detectFrameworks(dir);
    expect(result.frameworks).toEqual([{ name: 'generic' }]);
    rmSync(dir, { recursive: true });
  });
});

describe('detectFrameworks: React and Firebase', () => {
  it('detects React from react or react-dom, with the version', () => {
    const a = createTempProject({ react: '^19.0.0' });
    const b = createTempProject({ 'react-dom': '~18.3.1' });
    expect(detectFrameworks(a).frameworks).toEqual([{ name: 'react', version: '19.0.0' }]);
    expect(detectFrameworks(b).frameworks).toEqual([{ name: 'react', version: '18.3.1' }]);
    rmSync(a, { recursive: true });
    rmSync(b, { recursive: true });
  });

  it('a Next.js app reports both nextjs and react', () => {
    const dir = createTempProject({ next: '^15.0.0', react: '^19.0.0', 'react-dom': '^19.0.0' });
    expect(detectFrameworks(dir).frameworks.map((f) => f.name)).toEqual(['nextjs', 'react']);
    rmSync(dir, { recursive: true });
  });

  it('detects Firebase from firebase, firebase-admin or firebase-functions', () => {
    for (const dep of ['firebase', 'firebase-admin', 'firebase-functions']) {
      const dir = createTempProject({ [dep]: '^11.0.0' });
      expect(detectFrameworks(dir).frameworks).toEqual([{ name: 'firebase', version: '11.0.0' }]);
      rmSync(dir, { recursive: true });
    }
  });

  it('detects a rules-only Firebase repo (no package.json) from firebase.json or firestore.rules', () => {
    for (const file of ['firebase.json', 'firestore.rules']) {
      const dir = mkdtempSync(join(tmpdir(), 'sg-fw-'));
      writeFileSync(join(dir, file), '{}');
      expect(detectFrameworks(dir).frameworks).toEqual([{ name: 'firebase' }]);
      rmSync(dir, { recursive: true });
    }
  });

  it('every detectable stack name is lower-case and matches a rule-id prefix', () => {
    const dir = createTempProject({
      next: '1', express: '1', '@prisma/client': '1', '@supabase/supabase-js': '1', react: '1', firebase: '1',
    });
    expect(detectFrameworks(dir).frameworks.map((f) => f.name).sort()).toEqual(
      ['express', 'firebase', 'nextjs', 'prisma', 'react', 'supabase'],
    );
    rmSync(dir, { recursive: true });
  });
});

describe('detectFramework (backward compat)', () => {
  it('returns primary framework', () => {
    const dir = createTempProject({ next: '^15.0.0' });
    const result = detectFramework(dir);
    expect(result.framework).toBe('nextjs');
    rmSync(dir, { recursive: true });
  });

  it('returns generic when no framework found', () => {
    const dir = createTempProject({});
    const result = detectFramework(dir);
    expect(result.framework).toBe('generic');
    rmSync(dir, { recursive: true });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Manifest-only fixtures: each project below holds only the files named, no source code.
// ---------------------------------------------------------------------------------------------------------------
function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'sg-fw-'));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}
const names = (dir: string): string[] => detectFrameworks(dir).frameworks.map((f) => f.name);
const pkg = (o: Record<string, unknown>): string => JSON.stringify(o);

describe('detectFrameworks: TypeScript, Prisma schema, Supabase folder', () => {
  it('TypeScript Node: typescript devDependency', () => {
    const dir = fixture({ 'package.json': pkg({ devDependencies: { typescript: '^5.4.0' } }) });
    expect(detectFrameworks(dir).frameworks).toEqual([{ name: 'typescript-generic', version: '5.4.0' }]);
  });

  it('TypeScript Node: tsconfig.json alone', () => {
    const dir = fixture({ 'package.json': pkg({ dependencies: { lodash: '1' } }), 'tsconfig.json': '{}' });
    expect(detectFrameworks(dir).frameworks).toEqual([{ name: 'typescript-generic' }]);
  });

  it('Prisma schema only: prisma/schema.prisma and schema.prisma with no dependency', () => {
    expect(names(fixture({ 'prisma/schema.prisma': 'model A { id Int @id }' }))).toEqual(['prisma']);
    expect(names(fixture({ 'schema.prisma': 'model A { id Int @id }' }))).toEqual(['prisma']);
  });

  it('supabase folder, no JS dependency: config.toml or migrations/', () => {
    expect(names(fixture({ 'supabase/config.toml': 'project_id = "x"' }))).toEqual(['supabase']);
    expect(names(fixture({ 'supabase/migrations/001_init.sql': 'select 1;' }))).toEqual(['supabase']);
  });

  it('a supabase folder with neither config.toml nor migrations/ is not a Supabase project', () => {
    expect(names(fixture({ 'supabase/README.md': 'notes' }))).toEqual(['generic']);
  });

  it('monorepo with empty root deps: workspace stacks are unioned (package.json workspaces array)', () => {
    const dir = fixture({
      'package.json': pkg({ name: 'root', workspaces: ['apps/*', 'packages/db'] }),
      'apps/web/package.json': pkg({ dependencies: { next: '^15.0.0', react: '^19.0.0' } }),
      'apps/api/package.json': pkg({ dependencies: { express: '^4.19.0', pg: '^8.0.0' } }),
      'packages/db/package.json': pkg({ dependencies: { '@prisma/client': '^5.0.0' } }),
      'packages/ignored/package.json': pkg({ dependencies: { firebase: '^11.0.0' } }),
    });
    expect(names(dir)).toEqual(['nextjs', 'express', 'prisma', 'react', 'postgresql']);
  });

  it('monorepo: workspaces object form and pnpm-workspace.yaml', () => {
    const a = fixture({
      'package.json': pkg({ workspaces: { packages: ['packages/*'] } }),
      'packages/ui/package.json': pkg({ dependencies: { react: '^19.0.0' } }),
    });
    const b = fixture({
      'package.json': pkg({ name: 'root' }),
      'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  # comment\n  - \"tools/cli\"\ncatalog:\n  - 'other/*'\n",
      'apps/site/package.json': pkg({ devDependencies: { typescript: '^5.0.0' } }),
      'tools/cli/package.json': pkg({ dependencies: { express: '^4.0.0' } }),
      'other/x/package.json': pkg({ dependencies: { firebase: '^11.0.0' } }),
    });
    expect(names(a)).toEqual(['react']);
    expect(names(b)).toEqual(['express', 'typescript-generic']);
  });

  it('workspaces are read at depth 1 only and never outside the root', () => {
    const dir = fixture({
      'package.json': pkg({ workspaces: ['apps/*', '../elsewhere', '/abs', 'deep/**/x'] }),
      'apps/web/nested/package.json': pkg({ dependencies: { next: '^15.0.0' } }),
    });
    expect(names(dir)).toEqual(['generic']);
  });

  it('a workspace folder that is a symlink is not followed', () => {
    const outside = fixture({ 'package.json': pkg({ dependencies: { next: '^15.0.0' } }) });
    const dir = fixture({ 'package.json': pkg({ workspaces: ['apps/*'] }), 'apps/.keep': '' });
    symlinkSync(outside, join(dir, 'apps', 'linked'));
    expect(names(dir)).toEqual(['generic']);
  });

  it('a symlinked folder in the MIDDLE of a workspace path is not followed (evil -> outside dir)', () => {
    const outside = fixture({ 'web/package.json': pkg({ dependencies: { next: '^15.0.0' } }) });
    const dir = fixture({ 'package.json': pkg({ workspaces: ['evil/web'] }), 'keep/.keep': '' });
    symlinkSync(outside, join(dir, 'evil'));
    expect(names(dir)).toEqual(['generic']);
  });

  it('a symlinked parent of a glob workspace is not listed or followed', () => {
    const outside = fixture({ 'web/package.json': pkg({ dependencies: { next: '^15.0.0' } }) });
    const dir = fixture({ 'package.json': pkg({ workspaces: ['apps/*'] }) });
    symlinkSync(outside, join(dir, 'apps'));
    expect(names(dir)).toEqual(['generic']);
  });

  it('supabase, prisma, firebase and tsconfig files behind a symlinked folder give no stack', () => {
    const outside = fixture({
      'config.toml': 'project_id = "x"', 'migrations/001.sql': 'select 1;', 'schema.prisma': 'model A { id Int @id }',
      'firestore.rules': 'x', 'tsconfig.json': '{}',
    });
    const dir = fixture({ 'package.json': pkg({}), 'keep/.keep': '' });
    symlinkSync(outside, join(dir, 'supabase'));
    symlinkSync(outside, join(dir, 'prisma'));
    expect(names(dir)).toEqual(['generic']);
  });

  it('a symlinked supabase/migrations folder inside a real supabase folder is not followed', () => {
    const outside = fixture({ '001.sql': 'select 1;' });
    const dir = fixture({ 'package.json': pkg({}), 'supabase/README.md': 'notes' });
    symlinkSync(outside, join(dir, 'supabase', 'migrations'));
    expect(names(dir)).toEqual(['generic']);
  });

  it('a symlinked file is not followed either, and a symlink that stays inside the root is refused too (decided: no links)', () => {
    const dir = fixture({ 'package.json': pkg({}), 'real/tsconfig.json': '{}', 'real/package.json': pkg({ dependencies: { next: '1' } }) });
    symlinkSync(join(dir, 'real', 'tsconfig.json'), join(dir, 'tsconfig.json'));
    expect(names(dir)).toEqual(['generic']);
    const ws = fixture({ 'package.json': pkg({ workspaces: ['link'] }), 'real/package.json': pkg({ dependencies: { next: '1' } }) });
    symlinkSync(join(ws, 'real'), join(ws, 'link'));
    expect(names(ws)).toEqual(['generic']);
  });

  it('a UTF-8 byte order mark at the start of package.json is ignored', () => {
    const dir = fixture({ 'package.json': '\uFEFF' + pkg({ dependencies: { next: '^15.0.0' } }) });
    expect(detectFrameworks(dir).frameworks).toEqual([{ name: 'nextjs', version: '15.0.0' }]);
  });

  it('existing stacks are unchanged for the current fixtures (no new name appears)', () => {
    const dir = createTempProject({
      next: '1', express: '1', '@prisma/client': '1', '@supabase/supabase-js': '1', react: '1', firebase: '1',
    });
    expect(names(dir)).toEqual(['nextjs', 'express', 'prisma', 'supabase', 'react', 'firebase']);
  });
});

describe('detectFrameworks: Python stacks are off in 0.15.0', () => {
  it('a Python manifest names no stack and no Python database driver is read', () => {
    expect(PYTHON_STACKS_ON).toBe(false);
    expect(names(fixture({ 'requirements.txt': 'fastapi==0.110\npsycopg2==2.9\n' }))).toEqual(['generic']);
    expect(names(fixture({ 'pyproject.toml': '[project]\ndependencies = ["fastapi", "asyncpg"]\n' }))).toEqual(['generic']);
    expect(names(fixture({ 'package.json': pkg({ dependencies: { next: '^15.0.0' } }), 'requirements.txt': 'fastapi\n' }))).toEqual(['nextjs']);
  });
});

describe.skipIf(!PYTHON_STACKS_ON)('detectFrameworks: Python manifests', () => {
  it('requirements.txt with fastapi', () => {
    const dir = fixture({ 'requirements.txt': '# deps\nfastapi[all]==0.110.0 ; python_version >= "3.9"\nuvicorn\n-r other.txt\n' });
    expect(names(dir)).toEqual(['python-generic', 'fastapi']);
  });

  it('requirements-dev.txt counts as a manifest; a plain requirements.txt without fastapi is python-generic only', () => {
    expect(names(fixture({ 'requirements-dev.txt': 'pytest\n' }))).toEqual(['python-generic']);
    expect(names(fixture({ 'requirements.txt': 'requests==2.31\nflask\ndjango\n' }))).toEqual(['python-generic']);
  });

  it('pyproject.toml [project] dependencies with fastapi', () => {
    const dir = fixture({
      'pyproject.toml': '[build-system]\nrequires = ["setuptools"]\n\n[project]\nname = "x"\ndependencies = [\n  "uvicorn",\n  "FastAPI[standard]>=0.100",  # api\n]\n',
    });
    expect(names(dir)).toEqual(['python-generic', 'fastapi']);
  });

  it('pyproject.toml [tool.poetry.dependencies] with fastapi', () => {
    const dir = fixture({ 'pyproject.toml': '[tool.poetry.dependencies]\npython = "^3.11"\nfastapi = "^0.110"\n' });
    expect(names(dir)).toEqual(['python-generic', 'fastapi']);
  });

  it('pyproject.toml with a dependency only in another section does not count', () => {
    const dir = fixture({ 'pyproject.toml': '[project]\nname = "x"\n\n[tool.other]\ndependencies = ["fastapi"]\n' });
    expect(names(dir)).toEqual(['python-generic']);
  });

  it('Pipfile [packages] with fastapi; [dev-packages] does not count', () => {
    expect(names(fixture({ Pipfile: '[packages]\nfastapi = "*"\n\n[dev-packages]\npytest = "*"\n' }))).toEqual(['python-generic', 'fastapi']);
    expect(names(fixture({ Pipfile: '[packages]\nrequests = "*"\n\n[dev-packages]\nfastapi = "*"\n' }))).toEqual(['python-generic']);
  });

  it('setup.py install_requires list literal with fastapi', () => {
    const dir = fixture({ 'setup.py': 'from setuptools import setup\nsetup(name="x", install_requires=["fastapi>=0.1", \'uvicorn\'])\n' });
    expect(names(dir)).toEqual(['python-generic', 'fastapi']);
  });

  it('Django and Flask are never emitted', () => {
    const dir = fixture({ 'requirements.txt': 'django==5.0\nflask==3.0\n' });
    expect(names(dir)).not.toContain('django');
    expect(names(dir)).not.toContain('flask');
  });

  it('JS repo with a stray .py file and no Python manifest emits no Python stack', () => {
    const dir = fixture({ 'package.json': pkg({ dependencies: { next: '^15.0.0' } }), 'scripts/tool.py': 'import fastapi\n' });
    expect(names(dir)).toEqual(['nextjs']);
  });

  it('a Python manifest that is a symlink is not followed', () => {
    const outside = fixture({ 'requirements.txt': 'fastapi\n' });
    const dir = fixture({ 'package.json': pkg({}) });
    symlinkSync(join(outside, 'requirements.txt'), join(dir, 'requirements.txt'));
    expect(names(dir)).toEqual(['generic']);
  });

  it('a manifest over the size cap is skipped, not read', () => {
    const dir = fixture({ 'requirements.txt': `${'#'.repeat(600 * 1024)}\nfastapi\n` });
    expect(names(dir)).toEqual(['python-generic']);
  });
});

describe('detectFrameworks: PostgreSQL drivers', () => {
  it.each(['pg', 'postgres', '@neondatabase/serverless'])('JS dependency %s emits postgresql', (dep) => {
    const dir = fixture({ 'package.json': pkg({ dependencies: { [dep]: '^1.2.3' } }) });
    expect(detectFrameworks(dir).frameworks).toEqual([{ name: 'postgresql', version: '1.2.3' }]);
  });

  it('a JS devDependency driver counts too; an unrelated name (pgsql-parser) does not', () => {
    expect(names(fixture({ 'package.json': pkg({ devDependencies: { pg: '8' } }) }))).toEqual(['postgresql']);
    expect(names(fixture({ 'package.json': pkg({ dependencies: { 'pgsql-parser': '1' } }) }))).toEqual(['generic']);
  });

  it.skipIf(!PYTHON_STACKS_ON).each(['psycopg', 'psycopg2', 'psycopg2-binary', 'asyncpg'])('Python dependency %s emits postgresql', (dep) => {
    const dir = fixture({ 'requirements.txt': `${dep}==1.0\n` });
    expect(names(dir)).toEqual(['postgresql', 'python-generic']);
  });

  it.skipIf(!PYTHON_STACKS_ON)('psycopg[binary] and an underscore spelling are recognised', () => {
    expect(names(fixture({ 'requirements.txt': 'psycopg[binary]>=3.1\n' }))).toContain('postgresql');
    expect(names(fixture({ 'pyproject.toml': '[project]\ndependencies = ["psycopg2_binary"]\n' }))).toContain('postgresql');
  });
});

describe('detectFrameworks: malformed manifests never throw', () => {
  it('invalid package.json (root and workspace) is skipped with one warning', () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dir = fixture({
      'package.json': '{ not json',
      'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
      'apps/a/package.json': '[1,2',
      'tsconfig.json': '{}',
    });
    expect(() => detectFrameworks(dir)).not.toThrow();
    expect(names(dir)).toEqual(['typescript-generic']);
    const count = warn.mock.calls.length;
    detectFrameworks(dir);
    expect(warn.mock.calls.length).toBe(count);
    warn.mockRestore();
  });

  it('package.json that is not an object, or has non-object dependencies, is tolerated', () => {
    expect(names(fixture({ 'package.json': '[]' }))).toEqual(['generic']);
    expect(names(fixture({ 'package.json': pkg({ dependencies: 'next', workspaces: 7 }) }))).toEqual(['generic']);
  });

  it('a symlinked Python manifest is not followed', () => {
    const outside = fixture({ 'requirements.txt': 'fastapi\n', 'pyproject.toml': '[project]\ndependencies = ["fastapi"]\n' });
    const dir = fixture({ 'package.json': pkg({}) });
    symlinkSync(join(outside, 'requirements.txt'), join(dir, 'requirements.txt'));
    symlinkSync(join(outside, 'pyproject.toml'), join(dir, 'pyproject.toml'));
    expect(names(dir)).toEqual(['generic']);
  });

  it('garbage Python manifests do not throw', () => {
    const dir = fixture({
      'requirements.txt': '\u0000\u0001 ]]][[[ \n"unterminated\n',
      'pyproject.toml': '[project\ndependencies = ["fastapi\n',
      Pipfile: '[[source]]\n= =\n',
      'setup.py': 'install_requires=[',
    });
    expect(() => detectFrameworks(dir)).not.toThrow();
    expect(names(dir)).toEqual(PYTHON_STACKS_ON ? ['python-generic'] : ['generic']);
  });
});
