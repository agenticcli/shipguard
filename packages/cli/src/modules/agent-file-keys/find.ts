/**
 * agent-file-keys/find.ts: the pure check (WP-11, F9). (files, policy) -> findings. No fs, no network, no clock.
 *
 * What the free scan misses in agent files, and only that:
 *  1. A secret-named value in a docs-role agent file (CLAUDE.md, AGENTS.md are `.md`): name-based rules skip docs
 *     paths, so `API_KEY=<random 40 characters>` pasted into CLAUDE.md was never looked at.
 *  2. The JSON spelling `"API_KEY": "<value>"` (.mcp.json, .claude/settings*.json, devcontainer.json): the quote
 *     between the name and the colon keeps the name-based rules from matching.
 *
 * How: no second detector. The very same secrets check runs on the agent file twice: as it is, with path roles on
 * (what the scan already reports), and on a copy where quoted JSON names are unquoted and the path role is off.
 * Only what the second run adds is reported. So a provider key is judged by the WP-10 format validators exactly as
 * in the scan (a real-format key blocks, a look-alike is LOW), a module finding is never weaker than the scan's
 * finding for the same value, and nothing is parsed (a JSON file that does not parse is read line by line like any
 * other text, so a broken file hides nothing).
 *
 * Dedupe is by value: file + line + a digest of the raw value (core/redact.ts getFindingKey). A look-alike on a line
 * can never hide a different real key on that line. The same value is skipped only when the scan's finding is at
 * least as strong (blocks when ours blocks).
 */
import type { FileInfo, Finding, Policy } from '@agenticcli/shared'
import { checkSecretsWithStats } from '../../checks/secrets.js'
import { compileDetectorRegex } from '../../core/re2-detector-engine.js'
import { getFindingKey } from '../../core/redact.js'
import { isAgentFilePath } from './paths.js'

// `"API_KEY":` -> `API_KEY:` (same line, same length of text before the value). `[ \t]*`, never `\s*`: a match must
// not swallow a newline, or every later line number would shift.
const QUOTED_NAME_RE = compileDetectorRegex(`["']([A-Za-z0-9_.\\-]{1,80})["'][ \\t]*:`)
// `Authorization: Bearer <token>` -> `auth_token: <token>` so the token-name rule judges the value.
const BEARER_RE = compileDetectorRegex(`authorization[ \\t]*[:=][ \\t]*(["']?)(?:bearer|token)[ \\t]+`, 'i')
// `"--api-key", "<value>"` (an args array: the flag and its value are two strings, often on two lines) ->
// `api-key: "<value>"` on the value's line. A newline between them stays where it was.
const FLAG_ARG_RE = compileDetectorRegex(`["']--?((?:[a-z0-9]+[_-])*(?:api[_-]?key|token|secret|password|passwd|auth[_-]?key|access[_-]?key))["'][ \\t]*,([ \\t]*\\r?\\n)?([ \\t]*)`, 'i')

/** Same line count as the input, by construction (no pattern above can match a newline). */
export function unquoteNames(content: string): string {
  return BEARER_RE.replace(FLAG_ARG_RE.replace(QUOTED_NAME_RE.replace(content, '$1:'), '$2$3$1: '), 'auth_token: $1')
}

function id(f: Finding): string {
  return `${f.file}\0${f.line ?? 0}\0${getFindingKey(f)}`
}

// A look-alike (LOW) never stops a push, in any file. Changed in place: a copy would lose the value digest that
// core/redact.ts keeps on the finding (non-enumerable), and the finding's identity would then be its masked text.
function settle(f: Finding): Finding {
  if (f.confidence === 'LOW') f.blocking = false
  return f
}

export function findAgentFileKeys(files: readonly FileInfo[], policy: Policy): Finding[] {
  const out = new Map<string, Finding>()
  for (const file of files) {
    if (!isAgentFilePath(file.relativePath)) continue
    const seen = new Map<string, Finding>()
    for (const f of checkSecretsWithStats([file], policy).findings) seen.set(id(f), f)
    const copy: FileInfo = { ...file, content: unquoteNames(file.content) }
    for (const raw of checkSecretsWithStats([copy], policy, { includeTests: true }).findings) {
      const f = settle(raw)
      const known = seen.get(id(f))
      // Skip only a finding the scan already has at the same strength. A stronger one is kept.
      if (known && !(f.blocking && !known.blocking)) continue
      const key = id(f)
      const prior = out.get(key)
      if (!prior || (f.blocking && !prior.blocking)) out.set(key, f)
    }
  }
  return [...out.values()]
}
