import { isRealDir, isRealFile, listDir, readManifest, warnOnce } from './manifest-read.js';
import { readPythonManifests } from './python-manifest.js';

export interface FrameworkEntry { name: string; version?: string }
export interface FrameworkDetectionResult { frameworks: FrameworkEntry[] }

// Keep backward-compatible single-framework type for callers that haven't migrated
export interface FrameworkInfo { framework: string; version?: string }

// Detection only names a stack; which rules of that stack are served is decided by the server. Names match the first
// part of the rule ids. Detection is a local, read-only hint made by string matching on a few small manifest files
// (bounded size, no symlinks followed); a malformed file is skipped with one warning and never fails the scan.
const ver = (v: unknown): string | undefined => (typeof v === 'string' ? v.replace(/[\^~]/, '') : undefined);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// The order the names are reported in (the first non-generic one is the "primary" stack).
const ORDER = [
  'nextjs', 'express', 'prisma', 'supabase', 'react', 'firebase', 'typescript-generic', 'postgresql', 'python-generic', 'fastapi', 'mcp-sdk',
];
// The official MCP SDK packages (TypeScript): the older single package and the split server package of the newer SDK.
const MCP_SDK_DEPS = ['@modelcontextprotocol/sdk', '@modelcontextprotocol/server'];
export const PYTHON_STACKS_ON = false;
const MAX_WORKSPACE_DIRS = 50;
const PG_JS_DEPS = ['pg', 'postgres', '@neondatabase/serverless'];
const PG_PY_DEPS = ['psycopg', 'psycopg2', 'psycopg2-binary', 'asyncpg'];

type Found = Map<string, FrameworkEntry>;
const add = (found: Found, name: string, version?: string) => {
  if (!found.has(name)) found.set(name, version === undefined ? { name } : { name, version });
};

// `base` is a folder relative to the scan root ('' = the root); every read goes through the root so that a symbolic
// link in any part of the path (for example a workspace folder or `supabase` that points outside) is refused.
const at = (base: string, name: string): string => (base === '' ? name : `${base}/${name}`);

function readPackageJson(root: string, base: string): Record<string, unknown> {
  const rel = at(base, 'package.json');
  const text = readManifest(root, rel);
  if (text === null) return {};
  try {
    const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    return isObj(parsed) ? parsed : {};
  } catch (err) {
    warnOnce(`Could not read ${rel}: ${err instanceof Error ? err.message : String(err)}`);
    return {};
  }
}

/** The JavaScript, TypeScript, Prisma, Supabase, Firebase and Postgres signals of one folder (its package.json and files). */
function detectJsDir(root: string, base: string, pkg: Record<string, unknown>, found: Found) {
  const real = (name: string) => isRealFile(root, at(base, name));
  const deps: Record<string, unknown> = {
    ...(isObj(pkg.dependencies) ? pkg.dependencies : {}),
    ...(isObj(pkg.devDependencies) ? pkg.devDependencies : {}),
  };
  if (deps['next']) add(found, 'nextjs', ver(deps['next']));
  if (deps['express']) add(found, 'express', ver(deps['express']));
  // A Prisma project without a dependency (schema only) still has a schema.prisma.
  if (deps['prisma'] || deps['@prisma/client'] || real('prisma/schema.prisma') || real('schema.prisma')) {
    add(found, 'prisma', ver(deps['prisma'] ?? deps['@prisma/client']));
  }
  // A Supabase project without the JS client (CLI folder only) still has supabase/config.toml or supabase/migrations/.
  if (deps['@supabase/supabase-js'] || real('supabase/config.toml') || isRealDir(root, at(base, 'supabase/migrations'))) {
    add(found, 'supabase', ver(deps['@supabase/supabase-js']));
  }
  if (deps['react'] || deps['react-dom']) add(found, 'react', ver(deps['react'] ?? deps['react-dom']));
  const fbDep = deps['firebase'] ?? deps['firebase-admin'] ?? deps['firebase-functions'];
  // A Firebase project without a package.json dependency (rules-only repo) still has firebase.json or firestore.rules.
  if (fbDep || real('firebase.json') || real('firestore.rules')) add(found, 'firebase', ver(fbDep));
  if (deps['typescript'] || real('tsconfig.json')) add(found, 'typescript-generic', ver(deps['typescript']));
  const pg = PG_JS_DEPS.find((d) => deps[d]);
  if (pg) add(found, 'postgresql', ver(deps[pg]));
  const mcp = MCP_SDK_DEPS.find((d) => deps[d]);
  if (mcp) add(found, 'mcp-sdk', ver(deps[mcp]));
}

/** Workspace folders named by the root: package.json `workspaces` and pnpm-workspace.yaml `packages` (depth 1 only). */
function workspaceDirs(root: string, pkg: Record<string, unknown>): string[] {
  const patterns: unknown[] = [];
  const ws = pkg.workspaces;
  if (Array.isArray(ws)) patterns.push(...ws);
  else if (isObj(ws) && Array.isArray(ws.packages)) patterns.push(...ws.packages);
  const yaml = readManifest(root, 'pnpm-workspace.yaml');
  if (yaml !== null) {
    let inPackages = false;
    for (const raw of yaml.split('\n')) {
      const line = raw.replace(/(^|\s)#.*$/, '');
      if (/^packages\s*:/.test(line)) { inPackages = true; continue; }
      if (inPackages && /^\S/.test(line)) inPackages = false;
      const m = inPackages ? /^\s*-\s*['"]?([^'"]+?)['"]?\s*$/.exec(line) : null;
      if (m) patterns.push(m[1]);
    }
  }
  const dirs: string[] = [];
  for (const p of patterns) {
    if (typeof p !== 'string') continue;
    const pat = p.trim().replace(/^\.\//, '').replace(/\/+$/, '');
    // Only a literal folder ("apps/web") or a one-level glob ("apps/*", "packages/**") is followed.
    const glob = /^([A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*)\/\*{1,2}$/.exec(pat);
    const literal = /^[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$/.test(pat) ? pat : null;
    const parent = glob ? glob[1] : null;
    const candidates = parent !== null ? listDir(root, parent).map((n) => `${parent}/${n}`) : literal !== null ? [literal] : [];
    for (const c of candidates) {
      if (c.split('/').includes('..') || c.split('/').includes('node_modules')) continue;
      if (isRealDir(root, c) && !dirs.includes(c)) dirs.push(c);
      if (dirs.length >= MAX_WORKSPACE_DIRS) return dirs;
    }
  }
  return dirs;
}

export function detectFrameworks(projectDir: string): FrameworkDetectionResult {
  const found: Found = new Map();
  const rootPkg = readPackageJson(projectDir, '');
  detectJsDir(projectDir, '', rootPkg, found);

  for (const ws of workspaceDirs(projectDir, rootPkg)) {
    detectJsDir(projectDir, ws, readPackageJson(projectDir, ws), found);
  }

  // Python stacks come only from a Python manifest: a stray .py file in a JavaScript repo says nothing.
  // OFF in 0.15.0: no served rule is for a Python stack, so naming one would only add a stack name and a claim with nothing
  // behind it. The reader stays (core/python-manifest.ts, tested); switch PYTHON_STACKS_ON on in the release that serves them.
  if (PYTHON_STACKS_ON) {
    const py = readPythonManifests(projectDir);
    if (py.present) add(found, 'python-generic');
    if (py.deps.has('fastapi')) add(found, 'fastapi');
    if (PG_PY_DEPS.some((d) => py.deps.has(d))) add(found, 'postgresql');
  }

  const frameworks = ORDER.filter((n) => found.has(n)).map((n) => found.get(n) as FrameworkEntry);
  if (frameworks.length === 0) frameworks.push({ name: 'generic' });
  return { frameworks };
}

// Backward-compatible wrapper — returns the primary framework only
export function detectFramework(projectDir: string): FrameworkInfo {
  const { frameworks } = detectFrameworks(projectDir);
  const primary = frameworks.find(f => f.name !== 'generic') ?? frameworks[0];
  return { framework: primary.name, version: primary.version };
}
