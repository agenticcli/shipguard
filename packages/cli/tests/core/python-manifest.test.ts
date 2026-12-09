/**
 * Tests for the Python manifest reader: which files count as a Python project (requirements*.txt, pyproject.toml,
 * Pipfile, setup.py), how dependency names are normalised, and that malformed files add nothing and never throw.
 */
import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readPythonManifests } from '../../src/core/python-manifest.js';

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'sg-py-'));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

describe('readPythonManifests', () => {
  it('reports nothing for a folder without a Python manifest', () => {
    const r = readPythonManifests(fixture({ 'package.json': '{}', 'main.py': 'import fastapi' }));
    expect(r.present).toBe(false);
    expect([...r.deps]).toEqual([]);
  });

  it('normalises names and reads requirements lines, extras, markers, comments and options', () => {
    const r = readPythonManifests(fixture({
      'requirements.txt': 'FastAPI[all]==0.1  # api\nPsycopg2_Binary>=2 ; sys_platform == "linux"\n-e .\n--index-url https://example.invalid\n\n# only a comment\n',
    }));
    expect(r.present).toBe(true);
    expect([...r.deps].sort()).toEqual(['fastapi', 'psycopg2-binary']);
  });

  it('reads pyproject [project] dependencies (multi-line, extras with brackets) and poetry, skipping python', () => {
    const r = readPythonManifests(fixture({
      'pyproject.toml': '[project]\ndependencies = [\n  "a-lib[extra]>=1",\n  # "commented",\n  \'b_lib\',\n]\n\n[tool.poetry.dependencies]\npython = "^3.11"\nc-lib = { version = "1" }\n',
    }));
    expect([...r.deps].sort()).toEqual(['a-lib', 'b-lib', 'c-lib']);
  });

  it('reads Pipfile [packages] only and setup.py install_requires', () => {
    const r = readPythonManifests(fixture({
      Pipfile: '[packages]\nfoo = "*"\n[dev-packages]\nbar = "*"\n',
      'setup.py': 'setup(install_requires=["baz>=1", "qux"], extras_require={"x": ["nope"]})',
    }));
    expect([...r.deps].sort()).toEqual(['baz', 'foo', 'qux']);
  });

  it('a malformed file does not throw and the manifest still counts as present', () => {
    const r = readPythonManifests(fixture({ 'pyproject.toml': '[project\ndependencies = ["x', 'setup.py': 'install_requires = [' }));
    expect(r.present).toBe(true);
  });
});
