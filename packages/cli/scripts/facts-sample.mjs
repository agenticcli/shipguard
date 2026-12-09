#!/usr/bin/env node
/**
 * facts-sample.mjs: DEV ONLY (not in the npm `files` list). Runs the agent-setup facts extractor over agent config files in
 * folders and writes one JSON line per fact, to measure fact correctness on real files. Reads only; never runs anything.
 *
 * Usage (from packages/cli):
 *   node scripts/facts-sample.mjs <out.jsonl> <repoDir> [<repoDir> ...]
 *
 * Each <repoDir> is one repo checkout. Output line: { repo, file, kind, key, value, tier }. A summary
 * (files read per file kind, files and facts per fact kind) is printed and written to <out.jsonl>.summary.json.
 */
import fg from 'fast-glob'
import { build } from 'tsup'
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const [out, ...dirs] = process.argv.slice(2)
if (!out || dirs.length === 0) {
  console.error('usage: node scripts/facts-sample.mjs <out.jsonl> <repoDir> [<repoDir> ...]')
  process.exit(2)
}

const here = fileURLToPath(new URL('.', import.meta.url))
const tmp = mkdtempSync(join(tmpdir(), 'facts-sample-'))
try {
  // The extractor is TypeScript with no dependencies: bundle it to a temp file and load that.
  await build({
    entry: { facts: resolve(here, '../src/modules/agent-inventory/facts.ts'), classify: resolve(here, '../src/modules/agent-inventory/classify.ts') },
    outDir: tmp, format: ['esm'], platform: 'node', dts: false, sourcemap: false, clean: false, silent: true, outExtension: () => ({ js: '.mjs' }),
  })
  const { extractFacts } = await import(pathToFileURL(join(tmp, 'facts.mjs')).href)
  const { classifyRepoPaths } = await import(pathToFileURL(join(tmp, 'classify.mjs')).href)

  const GLOBS = [
    '**/.claude-plugin/plugin.json', '**/.cursor-plugin/plugin.json', '**/.mcp.json',
    '.claude/settings.json', '.claude/settings.local.json', '.codex/config.toml', '.cursor/hooks.json', '.cursor/cli.json',
    '.cursor/mcp.json', '.vscode/mcp.json',
  ]
  const MAX_BYTES = 1048576
  const lines = []
  const filesByKind = {}
  const factFiles = {}
  const factCount = {}
  for (const dir of dirs) {
    const root = resolve(dir)
    const found = await fg(GLOBS, { cwd: root, dot: true, onlyFiles: true, followSymbolicLinks: false, deep: 12, ignore: ['**/node_modules/**', '**/.git/**', '**/dist/**'] })
    for (const item of classifyRepoPaths(found)) {
      if (item.kind === 'skill-md' || item.kind === 'plugin-json') continue
      const st = lstatSync(join(root, item.rel))
      if (!st.isFile() || st.size > MAX_BYTES) continue
      let text
      try {
        text = readFileSync(join(root, item.rel), 'utf8')
      } catch {
        continue
      }
      filesByKind[item.rel.replace(/^.*\//, '') + ' (' + item.kind + ')'] = (filesByKind[item.rel.replace(/^.*\//, '') + ' (' + item.kind + ')'] ?? 0) + 1
      for (const f of extractFacts(item.kind, item.rel, text)) {
        lines.push(JSON.stringify({ id: `${f.kind}|${f.file}|${f.key}`, repo: basename(root), file: f.file, kind: f.kind, key: f.key, value: f.value, tier: f.tier }))
        factCount[f.kind] = (factCount[f.kind] ?? 0) + 1
        ;(factFiles[f.kind] ??= new Set()).add(`${basename(root)}/${f.file}`)
      }
    }
  }
  writeFileSync(out, lines.length > 0 ? lines.join('\n') + '\n' : '')
  const summary = {
    repos: dirs.length,
    filesRead: filesByKind,
    perKind: Object.fromEntries(Object.keys(factCount).sort().map((k) => [k, { facts: factCount[k], files: factFiles[k].size }])),
  }
  writeFileSync(out + '.summary.json', JSON.stringify(summary, null, 2) + '\n')
  console.log(JSON.stringify(summary, null, 2))
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
