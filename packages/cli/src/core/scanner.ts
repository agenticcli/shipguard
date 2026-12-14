import { lstat, readFile, realpath } from 'node:fs/promises'
import { sha256 } from '@noble/hashes/sha2.js'
import { join } from 'node:path'
import { loadPolicy } from './policy.js'
import { computeRiskScore } from './risk-score.js'
import { applyVerdict } from './verdict.js'
import { isGitRepo, getChangedFilesDetailed, listGitTracked } from './git.js'
import {
  readFiles,
  readCandidate,
  settleSymlinks,
  capReached,
  createReadState,
  compareScanPaths,
  MAX_SKIPPED_NAMES,
  DEFAULT_MAX_FILE_SIZE_BYTES,
  DEFAULT_MAX_CHUNKED_FILE_BYTES,
  DEFAULT_MAX_TOTAL_BYTES,
  DEFAULT_MAX_FILES,
  type ReadFilesResult,
} from '../utils/fs.js'
import { buildIgnoreRules, classifyIgnored, isShipguardArtifactPath, readIgnoreEntries, selfArtifactIgnorePatterns } from './ignore.js'
import { logger } from '../utils/logger.js'
import { assertCwdAlive } from '../utils/cwd-guard.js'
import { secretsCheck, checkSecretsWithStats } from '../checks/secrets.js'
import { authCheck, layoutCandidatePaths } from '../checks/auth.js'
import { databaseCheck } from '../checks/database.js'
import { payments } from '../checks/payments.js'
import { deploymentCheck } from '../checks/deployment.js'
import { degradeClassOf } from '@agenticcli/shared'
import type { FileInfo, Finding, ScanOptions, ScanResult, QualityGateRule, DegradeReason, ScanCoverage } from '@agenticcli/shared'
import { runProRulesWithDispatch, runProRules } from './pro-scanner.js'
import { dropPathRoleFindings, dropSqlSafeInterpolation } from './precision-filters.js'
import { loadChecksumManifest } from './coderef-dispatch.js'
import { applyPolicyIgnores, applySuppressions, canBeDismissedByEdit, isLineSuppressed } from './suppression.js'
import { loadBundledRules } from './bundled-rules.js'
import { dedupeLegacyAgainstCorpus } from './legacy-corpus-map.js'
import { collapseSameIssueFindings } from './collapse-findings.js'
import { wordEnvFindingsByGit, fillMissingLines, dropTestValueFindings, dropTestPathInjectionNoise, judgeCorpusKeyFindings, lowerFakeKeyConfidence } from './tidy-findings.js'
import { getFindingKey, redactFindingsEvidence } from './redact.js'
import type { ActiveModules } from '../modules/index.js'
import { isVirtualPath } from '../modules/virtual-path.js'
import { cleanPath } from './safe-text.js'

const CHECK_MODULES = [secretsCheck, authCheck, databaseCheck, payments, deploymentCheck]

// Kept for callers/tests that import it from here; the implementation moved to core/ignore.ts so the
// full scan and `--changed` share ONE ignore list.
export { selfArtifactIgnorePatterns }

/** The scan result plus what was scanned, skipped and ignored (always present on a real scan). */
export interface ScanResultWithMeta extends ScanResult {
  coverage: ScanCoverage
}

/**
 * Content-addressed digest of everything the scan read.
 *
 * `sha256( for each reading, in sorted path order: path + NUL + hex(sha256(content)) + LF )`.
 *
 * Sorted path order (the same `compareScanPaths` ordering rec #7 established) makes it
 * reproducible; hashing per-file content rather than concatenating raw bytes keeps a
 * rename from being invisible and keeps file boundaries unambiguous.
 *
 * Note what it covers: the NORMALIZED content the checks actually ran against (BOM
 * stripped, CRLF folded to LF, UTF-16 decoded, NUL replaced by a space), not the raw bytes on
 * disk. A file with several plausible readings contributes one line per reading. That is the honest
 * thing to attest to, because it is what produced the findings. NUL-bearing and UTF-16 files that
 * used to be unread now enter the digest, so the digest of such trees differs from 0.8.1.
 *
 * Returns undefined when nothing was read - an empty digest would falsely imply "I looked
 * and there was nothing", which is not the same as "I read no files".
 */
export function computeTreeDigest(files: FileInfo[]): string | undefined {
  if (files.length === 0) return undefined
  const encoder = new TextEncoder()
  const lines = files
    .map((f) => `${f.relativePath}\0${toHex(sha256(encoder.encode(f.content)))}\n`)
    .sort(compareScanPaths)
  return toHex(sha256(encoder.encode(lines.join(''))))
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * A path with several plausible readings is checked once per reading. Drop the repeats that
 * come from readings of the SAME file (same rule, file and line); findings of other files and
 * `collapseSameIssueFindings` are untouched.
 */
function dedupeAcrossReadings(findings: Finding[], files: FileInfo[]): Finding[] {
  const counts = new Map<string, number>()
  for (const f of files) counts.set(f.relativePath, (counts.get(f.relativePath) ?? 0) + 1)
  const multi = new Set([...counts].filter(([, n]) => n > 1).map(([p]) => p))
  if (multi.size === 0) return findings
  // The key holds the identity of the matched VALUE: two different keys of one rule on one line are two
  // findings, never one (a look-alike must not swallow a real key). A repeat of the same value keeps the
  // stronger reading (a blocking one over a non-blocking one), in the position of the first.
  const keptAt = new Map<string, number>()
  const out: Finding[] = []
  for (const f of findings) {
    if (!f.file || !multi.has(f.file)) { out.push(f); continue }
    const key = `${f.id}\0${f.file}\0${f.line ?? ''}\0${getFindingKey(f)}\0${f.line === undefined ? `${f.title}\0${f.evidence ?? ''}` : ''}`
    const at = keptAt.get(key)
    if (at === undefined) { keptAt.set(key, out.length); out.push(f) }
    else if (f.blocking && !out[at].blocking) out[at] = f
  }
  return out
}

/**
 * `--changed` only: the layouts above a changed page that did NOT change. The auth check decides whether an admin or
 * dashboard page is gated by reading the page and the layouts above it; with only the changed files it would call a page
 * "unprotected" when the gating `layout.tsx` is simply unchanged. These files are read-only context for the auth check:
 * never scanned, never counted, never a finding (findings on them are dropped by the caller). A symlink, a file over
 * 1 MB or a file with NUL bytes is not read.
 */
async function unchangedLayoutContext(cwd: string, files: FileInfo[]): Promise<FileInfo[]> {
  const have = new Set(files.map((f) => f.relativePath))
  const wanted = new Set<string>()
  // eslint-disable-next-line no-restricted-syntax -- path classifier, not content
  const pageRe = /(?:^|\/)page\.[tj]sx?$/
  for (const f of files) if (pageRe.test(f.relativePath)) for (const p of layoutCandidatePaths(f.relativePath)) if (!have.has(p)) wanted.add(p)
  const out: FileInfo[] = []
  for (const rel of wanted) {
    const full = join(cwd, rel)
    try {
      const st = await lstat(full)
      if (!st.isFile() || st.size > 1_000_000) continue
      const content = await readFile(full, 'utf-8')
      if (content.includes('\0')) continue
      out.push({ path: full, relativePath: rel, content })
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') logger.debug(`[shipguard] layout context ${rel} not read: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return out
}

const sortedCapped = (names: string[]): string[] => [...names].sort(compareScanPaths).slice(0, MAX_SKIPPED_NAMES)

function buildCoverage(
  state: ReadFilesResult,
  mode: 'full' | 'changed',
  changed?: { listed: number; outsideScope: number; nothingToCheck?: true },
): ScanCoverage {
  return {
    discovered: state.discovered,
    scanned: state.acceptedPaths,
    skipped: {
      binary: state.skippedBinary,
      tooLarge: state.skippedTooLarge,
      symlink: state.skippedSymlinks,
      unknownBinary: state.skippedUnknownBinary,
      invalidUtf8: state.invalidUtf8Files.length,
      unreadable: state.unreadableFiles.length,
      special: state.skippedSpecial,
      binaryHeadOnly: state.skippedBinaryHeadOnly,
      ...(state.chunkedFiles > 0 ? { keysOnly: state.chunkedFiles } : {}),
    },
    decoded: {
      utf16: state.utf16Decoded,
      nulSubstituted: state.nulSubstituted,
      multiReading: state.multiReading,
      asciiStrings: state.asciiStrings,
      binaryStringsScanned: state.binaryStringsScanned,
    },
    truncated: state.truncated && state.truncatedBy ? { by: state.truncatedBy, notReached: state.notReached } : false,
    ignoredByDefault: state.ignoredByDefault,
    ignoredByUser: state.ignoredByUser,
    selfArtifacts: state.selfArtifacts,
    mode,
    ...(changed ? { changed } : {}),
    files: {
      binary: sortedCapped(state.skippedBinaryFiles),
      tooLarge: sortedCapped(state.skippedTooLargeFiles),
      symlink: sortedCapped(state.skippedSymlinkFiles),
      symlinkOutside: sortedCapped(state.skippedSymlinkOutsideFiles),
      unknownBinary: sortedCapped(state.skippedUnknownBinaryFiles),
      special: sortedCapped(state.skippedSpecialFiles),
      nulSubstituted: sortedCapped(state.nulSubstitutedFiles),
      selfArtifacts: sortedCapped(state.selfArtifactFiles),
      invalidUtf8: sortedCapped(state.invalidUtf8Files.map((f) => f.relativePath)),
      unreadable: sortedCapped(state.unreadableFiles),
      ...(state.chunkedFiles > 0 ? { keysOnly: sortedCapped(state.chunkedFileNames) } : {}),
    },
  }
}

export async function scan(
  options: ScanOptions,
  proRules?: QualityGateRule[],
  onProgress?: (current: number, total: number, file: string) => void,
  modules?: ActiveModules,
  /** Filled with the paths the rules ran over (real and virtual files), for the screen's per-area checks. Never printed as a list. */
  ran?: { paths: string[] },
): Promise<ScanResultWithMeta> {
  const cwd = process.cwd()
  const policy = await loadPolicy(cwd)

  // ONE ignore list for both read paths: defaults, ShipGuard's own artifacts (wherever the policy put
  // them) and policy.ignore.paths.
  const ignoreRules = buildIgnoreRules(policy)

  // Resolve limits from policy - merged with defaults in loadPolicy, but fall back to constants
  // in case an older/minimal policy object is passed (e.g. from test mocks without limits).
  const limits = {
    maxFileSizeBytes: policy.limits?.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES,
    maxTotalBytes: policy.limits?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
    maxFiles: policy.limits?.maxFiles ?? DEFAULT_MAX_FILES,
  }

  let state: ReadFilesResult
  let mode: 'full' | 'changed' = 'full'
  let nothingToCheck = false
  let changedInfo: { listed: number; outsideScope: number; nothingToCheck?: true } | undefined

  if (options.changedOnly && isGitRepo(cwd)) {
    mode = 'changed'
    state = createReadState()
    // getChangedFilesDetailed() throws GitCommandError on a genuine git failure - intentionally NOT
    // caught here: a git failure must map to exit 3 (RUNTIME_ERROR), never to "0 files, SAFE".
    const changed = getChangedFilesDetailed(cwd)
    const listed = changed.paths.length + changed.unaddressable.length + changed.outsideScope
    changedInfo = { listed, outsideScope: changed.outsideScope }

    // The same ignore rules as the full scan, counted exactly per rule.
    const defaultCounts = new Map<string, number>()
    const candidates: string[] = []
    let ownFilesOnly = true // every changed path is ShipGuard's own state (.shipguard/**)
    for (const rp of changed.paths) {
      if (!isShipguardArtifactPath(rp)) ownFilesOnly = false
      const rule = classifyIgnored(rp, ignoreRules)
      if (!rule && isShipguardArtifactPath(rp)) { state.selfArtifacts++; if (state.selfArtifactFiles.length < MAX_SKIPPED_NAMES) state.selfArtifactFiles.push(rp) }
      else if (!rule) candidates.push(rp)
      else if (rule.by === 'user') state.ignoredByUser++
      else defaultCounts.set(rule.pattern, (defaultCounts.get(rule.pattern) ?? 0) + 1)
    }
    state.ignoredByDefault = [...defaultCounts].map(([pattern, files]) => ({ pattern, files }))
    // Rec #7: sort BEFORE the cap; git's diff order is not a contract.
    candidates.sort(compareScanPaths)

    // A name that is not valid UTF-8 cannot be addressed safely: degraded, never aliased.
    for (const display of changed.unaddressable) {
      logger.warn(`[shipguard] Changed file name is not valid UTF-8 and cannot be addressed safely: ${display}`)
      state.unreadableFiles.push(display)
      state.unaddressableCount++
    }
    // Folders git warned about ("could not open directory"): their files are not in the listing, so
    // the scan is incomplete. DEGRADED (UNREADABLE_FILE), counted, never silent.
    for (const display of changed.unreadable ?? []) {
      logger.warn(`[shipguard] git could not read ${display}; files under it are NOT scanned`)
      state.unreadableFiles.push(display)
    }
    state.discovered = candidates.length + changed.unaddressable.length + (changed.unreadable ?? []).length

    // Git ran fine and the only changes are ShipGuard's own files (or there are none): there is
    // nothing to check. Anything else that leaves 0 files (changed files that are all ignored,
    // outside the scan folder, unreadable or not valid UTF-8) is NOT this case and stays degraded.
    if (
      ownFilesOnly && changed.outsideScope === 0 && changed.unaddressable.length === 0 &&
      (changed.unreadable ?? []).length === 0
    ) {
      nothingToCheck = true
      changedInfo.nothingToCheck = true
    } else if (candidates.length === 0 && !options.json) {
      logger.warn(
        '`--changed` scans only files that differ from git; every changed file was ignored or could not be read. ' +
        'Run `shipguard scan` for the whole tree.',
      )
    }

    const canonicalCwd = await realpath(cwd).catch(() => cwd)
    const cwdWithSep = canonicalCwd.endsWith('/') ? canonicalCwd : canonicalCwd + '/'
    let processed = 0
    const changedLinks: string[] = []

    for (let i = 0; i < candidates.length; i++) {
      const hit = capReached(state, limits)
      if (hit) {
        state.truncated = true
        state.truncatedBy = hit
        state.notReached = candidates.length - i
        break
      }
      const relPath = candidates[i]
      const fullPath = join(cwd, relPath)
      // Symlink / root-containment guard - matches the normal path's followSymbolicLinks:false.
      // realpath() throws ENOENT for dangling symlinks (and files deleted since git listed them)
      // -> accumulated as unreadable (degraded, never silently skipped).
      // A symlink is never followed (privacy): same SYMLINK_SKIPPED as the full scan, not "unreadable".
      let isLink = false
      try {
        isLink = (await lstat(fullPath)).isSymbolicLink()
      } catch {
        isLink = false // gone since git listed it: the realpath step below reports it as unreadable
      }
      if (isLink) {
        // Settled after the loop: a link to a file this scan really read hides nothing (settleSymlinks).
        changedLinks.push(relPath)
        onProgress?.(++processed, candidates.length, relPath)
        continue
      }
      let resolvedPath: string | undefined
      try {
        resolvedPath = await realpath(fullPath)
      } catch (realpathErr: unknown) {
        const detail = realpathErr instanceof Error ? realpathErr.message : String(realpathErr)
        logger.warn(`[shipguard] Could not resolve path for changed file ${relPath}: ${detail}`)
        state.unreadableFiles.push(relPath)
      }
      if (resolvedPath !== undefined) {
        if (!resolvedPath.startsWith(cwdWithSep) && resolvedPath !== canonicalCwd) {
          logger.warn(
            `[shipguard] Refusing out-of-root path for changed file ${relPath}: ` +
            `resolved to ${resolvedPath} which is outside ${canonicalCwd}`,
          )
          state.unreadableFiles.push(relPath)
        } else {
          await readCandidate(state, { readPath: resolvedPath, path: fullPath, rel: relPath }, limits.maxFileSizeBytes)
        }
      }
      onProgress?.(++processed, candidates.length, relPath)
    }
    await settleSymlinks(cwd, state, changedLinks)
  } else {
    if (options.changedOnly && !isGitRepo(cwd)) {
      logger.warn('--changed flag set but not a git repository - scanning all files')
    }
    state = await readFiles(cwd, ['**/*'], [], {
      maxFileSizeBytes: limits.maxFileSizeBytes,
      maxTotalBytes: limits.maxTotalBytes,
      maxFiles: limits.maxFiles,
      onProgress,
      ignoreRules,
    })
  }

  // The folder can vanish mid-scan; every file would then be "unreadable". End with an error (exit 3).
  assertCwdAlive()
  const files = state.files
  const skippedTooLarge = state.skippedTooLarge
  const skippedTooLargeFiles = state.skippedTooLargeFiles
  const skippedSymlinks = state.skippedSymlinks
  const skippedSymlinkFiles = state.skippedSymlinkFiles
  const truncated = state.truncated
  const changedInvalidUtf8 = state.invalidUtf8Files
  const changedUnreadable = state.unreadableFiles

  // Module seam: virtual files from the modules' collectors (`@pkg/...`, `@change/...`, ...). They go to the
  // Pro rules and the module checks only: never to the legacy checks, the tree digest, the coverage or `filesScanned`.
  // No module on = no virtual file and `moduleFiles` is the very same array as `files`.
  // Pieces of a file over the size cap (`chunk`) go to the key check only: every other check and rule source skips such
  // a file as it did before chunking (running them on every piece multiplied the scan time on big bundled files).
  const wholeFiles = files.some((f) => f.chunk === true) ? files.filter((f) => f.chunk !== true) : files
  const virtualFiles = modules ? await modules.collect({ root: cwd, mode, files: wholeFiles }) : []
  // A REAL repo file whose path starts with a virtual prefix (a folder named `@pkg/`) must not pass for a virtual
  // file, or a repo could steer the rules written for collector output (or a `shipguard-ignore` comment in the real
  // file silence a finding on a virtual file of the same name). It is never dropped (a hostile repo could hide a
  // payload there): every check and rule gets it under the path `/@pkg/...`, which is not a reserved path (and still
  // matches `**/` globs, unlike `./@pkg/...`), so it is judged like any real file. Its findings are given back the
  // real path once the path-based steps are done. The tree digest and coverage keep reading `files`.
  const reservedReal = new Set(files.filter((f) => isVirtualPath(f.relativePath)).map((f) => `/${f.relativePath}`))
  const realRulable = reservedReal.size > 0 ? files.map((f) => (isVirtualPath(f.relativePath) ? { ...f, relativePath: `/${f.relativePath}` } : f)) : files
  const ruleFiles = realRulable.some((f) => f.chunk === true) ? realRulable.filter((f) => f.chunk !== true) : realRulable
  const moduleFiles = virtualFiles.length > 0 ? [...ruleFiles, ...virtualFiles] : ruleFiles
  if (ran) ran.paths = moduleFiles.map((f) => f.relativePath)

  // Free-tier findings. Apply inline suppression  so
  // `// shipguard-ignore: <ruleId> -- <reason>` works on free findings too, not
  // just pro ones. Suppressed findings are RETAINED (counted/recorded), only
  // marked suppressed:true + blocking:false — identical to the pro engine. The
  // pro path (runProRulesWithDispatch) applies its own per-finding suppression
  // internally, so we only post-process the free findings here.
  // The secrets check masks its own evidence at the source (checks/secrets.ts `redact()`);
  // remember which findings are its so the central redaction below leaves them byte-identical.
  const sourceRedacted = new Set<Finding>()
  // Test and placeholder values the checks skipped (counted for `coverage.ignoredTestValues`, never findings).
  let ignoredTestValues = 0
  let publicIdentifiers = 0
  const secretsSkippedByRole = { test: 0, example: 0, docs: 0 }
  // --changed: the auth check also sees the unchanged layouts above a changed page (context only, no finding on them).
  const authContext = mode === 'changed' ? await unchangedLayoutContext(cwd, realRulable) : []
  const legacyFindings = applySuppressions(
    CHECK_MODULES.flatMap((mod) => {
      let found: Finding[]
      if (mod === secretsCheck) {
        const withStats = checkSecretsWithStats(realRulable, policy, { includeTests: options.includeTests === true })
        for (const role of ['test', 'example', 'docs'] as const) secretsSkippedByRole[role] += withStats.skippedByPathRole[role]
        ignoredTestValues += withStats.ignoredTestValues
        publicIdentifiers += withStats.publicIdentifiers
        found = withStats.findings
        for (const f of found) sourceRedacted.add(f)
      } else if (mod === authCheck && authContext.length > 0) {
        const own = new Set(realRulable.map((f) => f.relativePath))
        found = mod.run([...realRulable, ...authContext], policy).filter((f) => own.has(f.file))
      } else {
        found = mod.run(ruleFiles, policy)
      }
      return found
    }),
    realRulable,
  )
  // The dotenv check sees files on disk: say "tracked in git" only when git tracks the file.
  wordEnvFindingsByGit(legacyFindings, listGitTracked(cwd))

  // Bundled corpus rules — the governed offline free set. These run
  // for EVERY scan including anonymous/offline ones: the bundle is compiled into this
  // binary, so there is no network call, no auth, and no credit to spend. They go through
  // runProRules (the declarative re2js-v1 engine) because that is the same engine the
  // platform's Gate C certifies each rule against — running them through a second,
  // different matcher would mean the shipped behaviour was never the certified behaviour.
  //
  // Not wrapped in try/catch: loadBundledRules() throws only when the bundle is absent,
  // empty, or a schema this build cannot read, and each of those means the scan applied
  // fewer rules than it claims. Letting it propagate maps to exit 3 in commands/scan.ts,
  // which is the honest outcome — a silently rule-less scan reporting "clean" is the
  // failure this whole change exists to remove.
  const bundledFindings = applySuppressions(runProRules(loadBundledRules(), ruleFiles, policy), realRulable)

  // Where a hand-written legacy check and a governed corpus rule both fired on the SAME
  // line, keep the corpus finding and drop the legacy duplicate. This can
  // never remove a detection — it only ever fires when both already matched.
  const { findings: dedupedLegacy, corpusFindings: dedupedCorpus, notes: dedupNotes, severityDisagreements } =
    dedupeLegacyAgainstCorpus(legacyFindings, bundledFindings, (cf) => {
      // A corpus finding is `suppressed` for two different reasons: the user's shipguard-ignore
      // comment, or the rule's own antiPattern exemption. Only the former may retire a legacy twin.
      if (cf.line === undefined) return false
      const file = realRulable.find((x) => x.relativePath === cf.file)
      return file !== undefined && canBeDismissedByEdit(cf) && isLineSuppressed(file.content.split('\n'), cf.line - 1, cf.id)
    })
  for (const n of dedupNotes) {
    logger.debug(
      `[shipguard] ${cleanPath(n.file)}:${n.line} — legacy finding "${n.legacyId}" superseded by governed ` +
      `corpus rule "${n.corpusId}" (same line, same defect).` +
      (n.blockingPromoted
        ? ` The legacy finding was blocking, so the corpus finding is reported as blocking to keep the gate behaviour.`
        : ''),
    )
  }
  // A same-line pair where the legacy check rates the defect HIGHER than the corpus rule.
  // Both findings are kept (dedup never softens a report), and the disagreement is warned
  // about rather than logged at debug: it is a real governance question about the corpus's
  // severity, and a silent resolution is how a `critical` quietly becomes a `high`.
  for (const d of severityDisagreements) {
    logger.warn(
      `[shipguard] ${cleanPath(d.file)}:${d.line} — "${d.legacyId}" (${d.legacySeverity}) and ` +
      `"${d.corpusId}" (${d.corpusSeverity}) describe the same defect with different severities. ` +
      `They are folded into one finding at the higher severity.`,
    )
  }

  let allFindings = [...dedupedLegacy, ...dedupedCorpus]

  let coderefDegraded = false

  if (proRules?.length) {
    // Load the build-time checksum manifest so coderef dispatch verifies each
    // module against its SHA-256 hash. Returns undefined if dist/checksum-manifest.json
    // does not exist (pre-build / test-injection path — dispatch skips check gracefully).
    // a tampered or absent-from-manifest module is fail-closed (not silent).
    const checksumManifest = loadChecksumManifest()
    const { findings: proFindings, degraded, warnings } = runProRulesWithDispatch(
      proRules,
      moduleFiles,
      policy,
      undefined,  // cliVersion — use default (reads from package.json)
      undefined,  // table — use default dispatch table
      checksumManifest,
    )
    allFindings = [...allFindings, ...proFindings]
    coderefDegraded = degraded
    for (const w of warnings) {
      logger.warn(w)
    }
  }

  // Findings of the modules' own pure checks (none while every module is a stub).
  // Inline `shipguard-ignore` comments count only in REAL repo files: a virtual file is third-party content and
  // cannot silence a finding (applySuppressions finds no lines for a virtual path).
  if (modules) allFindings = [...allFindings, ...applySuppressions(modules.run(moduleFiles, policy), realRulable)]

  // One issue = one finding. Several patterns of one rule (or several legacy secret patterns)
  // can match the same line; severity is additive in the risk score, so each extra match
  // would otherwise inflate the score and the verdict. See core/collapse-findings.ts.
  // A path read under several plausible readings is checked once per reading: drop the repeats.
  allFindings = dedupeAcrossReadings(allFindings, realRulable)

  const collapsed = collapseSameIssueFindings(allFindings)
  for (const n of collapsed.notes) {
    logger.debug(
      `[shipguard] ${cleanPath(n.file)}:${n.line} — "${n.id}" matched more than once (columns ` +
      `${n.keptColumn ?? '?'} and ${n.droppedColumn ?? '?'}); reported as one finding.`,
    )
  }
  allFindings = collapsed.findings

  // Reasoned `finding` exceptions from `shipguard ignore` (policy file): suppressed like an inline comment.
  allFindings = applyPolicyIgnores(allFindings, readIgnoreEntries(policy), reservedReal)

  // Tidy-up on the final list: a line for every file finding, LOW confidence for stand-in keys.
  // Before redaction: judging a key needs the matched text.
  fillMissingLines(allFindings, virtualFiles.length > 0 ? [...realRulable, ...virtualFiles] : realRulable)
  ignoredTestValues += dropTestValueFindings(allFindings)
  // Path-based skips judge the REPO's own paths. A virtual path (`@pkg/docs/...`, `@mcp-desc/test/...`) carries a name
  // chosen by a package or an MCP server, so a segment like `docs` or `test` must never drop its findings.
  const onRealFindings = <T>(fn: (real: Finding[]) => T): T => {
    const virtual = new Set(allFindings.filter((f) => isVirtualPath(f.file)))
    if (virtual.size === 0) return fn(allFindings)
    const order = [...allFindings]
    const real = allFindings.filter((f) => !virtual.has(f))
    const result = fn(real) // drops from `real` in place
    const kept = new Set(real)
    allFindings.splice(0, allFindings.length, ...order.filter((f) => virtual.has(f) || kept.has(f)))
    return result
  }
  onRealFindings(dropTestPathInjectionNoise)
  // A corpus key rule gets the key check's verdict on the same value: a look-alike is LOW and never stops.
  judgeCorpusKeyFindings(allFindings, virtualFiles.length > 0 ? [...realRulable, ...virtualFiles] : realRulable)
  // Test, example and docs files: path-shaped rules skip them (counted); `--include-tests` keeps them.
  const skippedByPathRole = onRealFindings((real) => dropPathRoleFindings(real, options.includeTests === true))
  for (const role of ['test', 'example', 'docs'] as const) skippedByPathRole[role] += secretsSkippedByRole[role]
  dropSqlSafeInterpolation(allFindings, realRulable)
  lowerFakeKeyConfidence(allFindings)
  // Give the real path back to a finding on a real file under a reserved folder (see `realRulable`).
  if (reservedReal.size > 0) for (const f of allFindings) if (reservedReal.has(f.file)) f.file = f.file.slice(1)

  // Redact secrets in every finding's evidence — the ONE central point (core/redact.ts).
  // Runs on the fully assembled list (legacy checks + bundled corpus + Pro rules) BEFORE
  // anything downstream reads it, so the JSON, text, SARIF, report files, history and hook
  // output can never carry a raw key. Corpus/Pro findings otherwise ship the matched text
  // verbatim (matcher-contract keeps evidence unredacted by design).
  redactFindingsEvidence(allFindings, sourceRedacted)

  const riskScore = computeRiskScore(allFindings)

  // Receipt: what bytes did this verdict actually look at? (rec #8)
  const treeDigest = computeTreeDigest(files)

  // Build machine-readable degradedReasons alongside the degraded boolean.
  // Each reason carries a stable code safe to key on in agent/CI logic.
  // scan.ts OR-merges its own pro-fetch-failure entry AFTER this point.
  const degradedReasons: DegradeReason[] = []

  if (skippedTooLarge > 0) {
    const named = skippedTooLargeFiles.slice(0, 10).join(', ')
    const extra = skippedTooLarge > skippedTooLargeFiles.length || skippedTooLargeFiles.length > 10
      ? ` (and others)`
      : ''
    degradedReasons.push({
      code: 'FILE_TOO_LARGE',
      detail: `${skippedTooLarge} file(s) exceeded the ${Math.round(Math.max(limits.maxFileSizeBytes, DEFAULT_MAX_CHUNKED_FILE_BYTES) / (1024 * 1024))} MB file size limit and were not scanned: ${named}${extra}`,
    })
  }

  // A text file over the size cap is read in pieces that only the key check sees (speed). The other checks and the
  // rules never read it, so it is NOT fully scanned: the scan is incomplete, as 0.13.3 was for a file this size.
  if (state.chunkedFiles > 0) {
    const named = state.chunkedFileNames.slice(0, 10).join(', ')
    const extra = state.chunkedFiles > Math.min(10, state.chunkedFileNames.length) ? ' (and others)' : ''
    degradedReasons.push({
      code: 'FILE_KEYS_ONLY',
      detail:
        `${state.chunkedFiles} file(s) are over the ${Math.round(limits.maxFileSizeBytes / 1024)} KB size cap and were checked for keys only, not fully scanned: ${named}${extra}. ` +
        `Raise limits.maxFileSizeBytes in shipguard.policy.yml to scan them fully.`,
    })
  }

  if (truncated && state.truncatedBy) {
    const capName = state.truncatedBy === 'maxFiles' ? `limits.maxFiles (${limits.maxFiles})` : `limits.maxTotalBytes (${limits.maxTotalBytes})`
    degradedReasons.push({
      code: 'OUTPUT_TRUNCATED',
      detail:
        `Collection stopped at ${capName}: ${state.notReached} file(s) were never reached. ` +
        `Results are incomplete. Raise the limit in shipguard.policy.yml or narrow the scan with ignore.paths.`,
    })
  }

  // Symlinks discovered but not followed: followSymbolicLinks:false means a subtree behind a symlinked directory
  // - or a symlinked file - is never scanned. One that stays inside the scan root is a listed note
  // (SYMLINK_SKIPPED); one that points OUTSIDE the root (or cannot be resolved) stops the scan
  // (SYMLINK_OUTSIDE_ROOT): never silently SAFE over a tree ShipGuard never opened. See DEGRADE_CLASS.
  const symlinksInside = skippedSymlinks - state.skippedSymlinkOutside
  if (symlinksInside > 0) {
    const outsideSet = new Set(state.skippedSymlinkOutsideFiles)
    const insideNames = skippedSymlinkFiles.filter((f) => !outsideSet.has(f))
    const named = insideNames.slice(0, 10).join(', ')
    const extra = symlinksInside > Math.min(10, insideNames.length) ? ` (and others)` : ''
    degradedReasons.push({
      code: 'SYMLINK_SKIPPED',
      detail: `${symlinksInside} symlink(s) pointing inside the scan folder were not followed (privacy moat) and were not scanned: ${named}${extra}`,
    })
  }
  if (state.skippedSymlinkOutside > 0) {
    const named = state.skippedSymlinkOutsideFiles.slice(0, 10).join(', ')
    const extra = state.skippedSymlinkOutside > Math.min(10, state.skippedSymlinkOutsideFiles.length) ? ` (and others)` : ''
    degradedReasons.push({
      code: 'SYMLINK_OUTSIDE_ROOT',
      detail: `${state.skippedSymlinkOutside} symlink(s) point outside the scan folder (or cannot be resolved), were not followed (privacy moat) and were not scanned: ${named}${extra}`,
    })
  }

  if (coderefDegraded) {
    degradedReasons.push({
      code: 'CODEREF_SKIPPED',
      detail: 'One or more pro coderef rules were skipped because they require a newer CLI version.',
    })
  }

  // Invalid-UTF-8 files (and UTF-16 with a BOM that does not decode): cannot scan without risking
  // false-negatives (secrets straddling a boundary destroyed by replacement chars).
  if (changedInvalidUtf8.length > 0) {
    const named = changedInvalidUtf8.slice(0, 10).map(f => f.relativePath).join(', ')
    const extra = changedInvalidUtf8.length > 10 ? ` (and ${changedInvalidUtf8.length - 10} more)` : ''
    degradedReasons.push({
      code: 'INVALID_UTF8',
      detail: `${changedInvalidUtf8.length} file(s) contained invalid UTF-8 (or UTF-16 with a BOM that does not decode) and were not scanned: ${named}${extra}`,
    })
  }

  // Unreadable files: I/O errors, permission issues, or a file NAME that is not valid UTF-8.
  // These are incomplete-scan conditions - NEVER safe.
  if (changedUnreadable.length > 0) {
    const named = changedUnreadable.slice(0, 10).join(', ')
    const extra = changedUnreadable.length > 10 ? ` (and ${changedUnreadable.length - 10} more)` : ''
    const badNames = state.unaddressableCount > 0
      ? ` ${state.unaddressableCount} of them have a file name that is not valid UTF-8, cannot be addressed safely and were never read.`
      : ''
    degradedReasons.push({
      code: 'UNREADABLE_FILE',
      detail: `${changedUnreadable.length} file(s) could not be read and were not scanned: ${named}${extra}.${badNames}`,
    })
  }

  // Files with NUL or control data that no reading explains and that show no real-binary evidence.
  if (state.skippedUnknownBinary > 0) {
    const named = state.skippedUnknownBinaryFiles.slice(0, 10).join(', ')
    const extra = state.skippedUnknownBinary > Math.min(10, state.skippedUnknownBinaryFiles.length) ? ' (and others)' : ''
    degradedReasons.push({
      code: 'UNSCANNED_UNKNOWN_BINARY',
      detail:
        `${state.skippedUnknownBinary} file(s) contain NUL or control data that no text reading explains and show no sign of a known binary format, so they were not scanned: ${named}${extra}. ` +
        `If they are safe, add their paths to ignore.paths in shipguard.policy.yml.`,
    })
  }

  // Nothing at all was scanned: never SAFE. Evaluated last so the detail can name every cause.
  if (state.acceptedPaths === 0) {
    const parts: string[] = []
    const add = (n: number, label: string): void => {
      if (n > 0) parts.push(`${n} ${label}`)
    }
    add(state.skippedBinary, 'binary')
    add(skippedTooLarge, 'too large')
    add(skippedSymlinks, 'symlink')
    add(state.skippedUnknownBinary, 'unknown binary')
    add(changedInvalidUtf8.length, 'invalid UTF-8')
    add(changedUnreadable.length, 'unreadable')
    add(state.skippedSpecial, 'special')
    add(state.notReached, 'not reached')
    degradedReasons.push({
      code: 'NO_FILES_SCANNED',
      detail: nothingToCheck
        ? '--changed: git reports no changed files, so nothing was scanned. This is NOT a safe-to-ship result: ' +
          'run `shipguard scan` (without --changed) to check the whole tree.'
        : `0 files were scanned (${state.discovered} candidate file(s)${parts.length > 0 ? `: ${parts.join(', ')}` : ''}, 0 readable). ` +
          `A scan that read nothing cannot report that shipping is safe.`,
    })
  }

  // `degraded` is set by a STOP reason only; a note (an unknown binary, an in-root symlink, a file over the size
  // ceiling) is listed in degradedReasons but leaves the scan not degraded (verdict: REVIEW_BEFORE_SHIP at most).
  const isDegraded = degradedReasons.some((r) => degradeClassOf(r.code) === 'stop') || undefined

  const coverage = { ...buildCoverage(state, mode, changedInfo), ignoredTestValues, skippedByPathRole, ...(publicIdentifiers > 0 ? { publicIdentifiers } : {}) }

  const modulesReport = modules?.report()
  const result: ScanResultWithMeta = {
    findings: allFindings,
    riskScore,
    filesScanned: state.acceptedPaths,
    timestamp: new Date().toISOString(),
    policyUsed: policy.project.name,
    // Degraded when ANY of: coderef version-skip, truncation, an oversized file, a symlink not
    // followed, an unreadable/invalid/unknown-binary file, OR nothing scanned at all. Real binaries
    // (skipped.binary) are NORMAL and intentionally EXCLUDED: a real image has no source to scan.
    // scan.ts OR-merges this with its own pro-fetch-failure flag.
    treeDigest,
    degraded: isDegraded,
    // Machine-readable WHY for each degrade source - safe to key on in agent logic.
    // scan.ts OR-merges its own PRO_RULES_UNAVAILABLE entry after pro-fetch failure.
    degradedReasons: degradedReasons.length > 0 ? degradedReasons : undefined,
    coverage,
    ...(modulesReport ? { modules: modulesReport } : {}),
  }

  // Stamp the fail-closed verdict. A direct `scan` caller gets a correct, already-mirrored verdict
  // without having to know the rule. commands/scan.ts re-applies this AFTER it OR-merges the
  // pro-fetch degradation; applyVerdict is idempotent, so both calls are safe.
  applyVerdict(result)

  return result
}
