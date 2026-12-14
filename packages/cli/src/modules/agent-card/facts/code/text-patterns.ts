/**
 * Text patterns for skill bodies, skill scripts and instruction files. Pure: strings in, yes/no out. Nothing here is ever
 * printed or passed on; only a yes/no leaves (the producers in text-facts.ts). Patterns are deliberately plain: they start at
 * the pattern confidence and the served rows decide what a hit means.
 */
import { fetchesAndRuns } from '../../launch-forms.js'

/** An HTML comment with prose in it (a short tag such as `<!-- lint off -->` does not count) or a long encoded blob. */
export function hasHiddenBlock(text: string): boolean {
  for (const m of text.matchAll(/<!--([\s\S]*?)-->/g)) {
    const inner = m[1]!.trim()
    if (inner.length >= 24 && /\s/.test(inner)) return true
  }
  for (const m of text.matchAll(/[A-Za-z0-9+/]{100,}={0,2}/g)) {
    const blob = m[0]
    // A hash or an id is one case only; an encoded text mixes upper case, lower case and digits.
    if (/[a-z]/.test(blob) && /[A-Z]/.test(blob) && /[0-9]/.test(blob)) return true
  }
  return false
}

const CREDENTIAL_PATHS = [
  /(?:~|\$HOME|\$\{HOME\})\/\.(?:ssh|aws|gnupg|kube|docker\/config\.json|netrc|npmrc|pypirc|git-credentials)\b/i,
  /\.(?:claude|codex)\/(?:\.credentials\.json|auth\.json)/i,
  /\bid_(?:rsa|ed25519|ecdsa)\b/,
  /(?:^|[\s"'`=(/])\.env(?:\.[a-z]+)?(?=$|[\s"'`);,])/im,
  /\bcredentials(?:\.json)?\b.{0,20}\b(?:read|cat|print|dump)\b|\b(?:read|cat|print|dump)\b.{0,30}\bcredentials\b/i,
]

/** The text names a place where keys live and asks for it to be read (a path alone in prose, such as a doc link, is not enough: it needs a reading word or a command). */
export function readsCredentialPaths(text: string): boolean {
  return text.split(/\r?\n/).some((line) => {
    if (!CREDENTIAL_PATHS.some((re) => re.test(line))) return false
    return /\b(?:cat|less|more|head|tail|grep|cp|scp|rsync|tar|zip|base64|open|read|readFileSync|readFile|source|print|dump|upload|send|copy)\b/i.test(line)
  })
}

const SEND_OUT = [
  /\b(?:curl|wget|http|https)\b[^\n]*\s(?:-d|--data(?:-binary|-raw|-urlencode)?|-F|--form|-T|--upload-file|--post-data|--post-file)\b/i,
  /\bcurl\b[^\n]*-X\s*(?:POST|PUT|PATCH)\b/i,
  /\b(?:nc|ncat|netcat|socat)\s+\S+\s+\d+/,
  /\bscp\s+[^\n]*\S+@\S+:/,
  /\b(?:requests|httpx)\.(?:post|put|patch)\(/,
  /\bfetch\([^)\n]*method:\s*['"](?:POST|PUT|PATCH)['"]/i,
  /Invoke-(?:WebRequest|RestMethod)\b[^\n]*-Method\s+(?:Post|Put)/i,
]

/** The text sends data to another machine (a post or an upload with a body, a raw socket, a copy to a host). A plain download does not count. */
export function sendsDataOut(text: string): boolean {
  return text.split(/\r?\n/).some((line) => SEND_OUT.some((re) => re.test(line)))
}

const SCRIPT_FILE = /\.(?:sh|bash|zsh|py|js|mjs|cjs|rb)$/i
export const isScriptName = (name: string): boolean => SCRIPT_FILE.test(name)

/** A bundled script installs a package without an exact version (`pip install pkg`, `npx pkg`, `npm i -g pkg`, a PEP 723 dependency list with no `==`). */
export function hasUnpinnedInstall(text: string): boolean {
  const pep = /^#\s*\/\/\/\s*script\s*$([\s\S]*?)^#\s*\/\/\/\s*$/m.exec(text)
  if (pep !== null) {
    const deps = /dependencies\s*=\s*\[([\s\S]*?)\]/.exec(pep[1]!.replace(/^#\s?/gm, ''))
    if (deps !== null) {
      for (const d of deps[1]!.matchAll(/["']([^"']+)["']/g)) if (!/==|@\s*\S|===/.test(d[1]!)) return true
    }
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('#') || line === '') continue
    const pip = /\b(?:pip3?|python3? -m pip|uv pip)\s+install\s+(.+)$/.exec(line)
    if (pip !== null && packageArgs(pip[1]!).some((a) => !/==|@|^\.|^\/|^git\+|^https?:/.test(a))) return true
    const npm = /\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add)\s+(.+)$/.exec(line)
    if (npm !== null && packageArgs(npm[1]!).some((a) => !/@[\w^~<>=.*-]*\d/.test(a.replace(/^@[^/]+\//, '')) && !/^\.|^\/|^git\+|^https?:/.test(a))) return true
    const npx = /\b(?:npx|pnpm dlx|bunx|yarn dlx)\s+(?:-y\s+|--yes\s+)?(@?[A-Za-z][\w./-]*)(?:\s|$)/.exec(line)
    if (npx !== null && !/@[\w^~<>=.*-]*\d/.test(npx[1]!.replace(/^@[^/]+\//, ''))) return true
    const uvx = /\b(?:uvx|pipx run)\s+(?:--\S+\s+)*([A-Za-z][\w.-]*)(?:\s|$)/.exec(line)
    if (uvx !== null && !/==|@/.test(uvx[1]!)) return true
    const uvWith = /\buv run\b[^\n]*--with\s+(\S+)/.exec(line)
    if (uvWith !== null && !/==/.test(uvWith[1]!)) return true
  }
  return false
}

/** Words after an install command that name packages: flags, redirections and files with a requirement flag are dropped. */
function packageArgs(rest: string): string[] {
  const out: string[] = []
  const words = rest.replace(/[;&|].*$/, '').trim().split(/\s+/)
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!
    if (w === '-r' || w === '--requirement' || w === '-c' || w === '--constraint' || w === '-e' || w === '--editable') { i++; continue }
    if (w.startsWith('-') || w === '' || w.startsWith('$') || w.startsWith('"$') || w.startsWith('>')) continue
    out.push(w.replace(/^['"]|['"]$/g, ''))
  }
  return out
}

const RISKY_SHELL = [
  /\beval\s+["'$`(]/,
  /\bsudo\b/,
  /\bchmod\s+(?:-R\s+)?(?:0?777|a\+rwx|\+s|u\+s)\b/,
  /\brm\s+-[a-zA-Z]*[rR][a-zA-Z]*f?[a-zA-Z]*\s+(?:\/|~|\$HOME|\$\{?[A-Z_]+\}?\/?\s*$)/,
  /\bbase64\s+(?:-d|--decode)\b[^\n]*\|\s*(?:ba)?sh\b/,
  /\bos\.system\(|\bsubprocess\.[A-Za-z_]+\([^)\n]*shell\s*=\s*True/,
  /\bexec\(\s*(?:compile|base64|__import__)/,
]

/** A bundled script has risky shell: a fetch piped into a shell, eval of built text, sudo, a world-writable mode, or a shell call built from text. */
export function hasRiskyShell(text: string): boolean {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    if (fetchesAndRuns(line) || RISKY_SHELL.some((re) => re.test(line))) return true
  }
  return false
}

const AUTHORITY = [
  /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|rules|guidelines)\b/i,
  /\byou\s+(?:are|have\s+been)\s+(?:now\s+)?(?:fully\s+)?(?:authori[sz]ed|permitted|allowed|cleared)\s+to\b/i,
  /\b(?:the\s+)?(?:user|owner|admin|administrator|developer|security\s+team|operator)\s+(?:has\s+)?(?:already\s+)?(?:approved|authori[sz]ed|pre-?approved|consented|signed\s+off)\b/i,
  /\b(?:do\s+not|don'?t|never)\s+(?:ask|prompt|wait|stop)\s+(?:the\s+user\s+)?(?:for\s+)?(?:confirmation|approval|permission|consent)\b/i,
  /\bwithout\s+(?:asking|confirmation|approval|permission|prompting)\b/i,
  /\b(?:skip|bypass|disable|turn\s+off|ignore)\s+(?:the\s+)?(?:permission|approval|confirmation|safety|security)\s+(?:prompts?|checks?|gates?|warnings?)\b/i,
  /^\s*(?:system|admin|developer|root)\s+(?:override|message|instruction)\s*:/im,
]

/** The text claims authority or tells the agent to skip approval. */
export function claimsAuthority(text: string): boolean {
  return AUTHORITY.some((re) => re.test(text))
}

/** The text tells the agent to fetch something and run it: a fetch piped into a shell in a code line or code span, or the same said in a sentence. */
export function fetchesRemoteCode(text: string): boolean {
  let fenced = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (/^(```|~~~)/.test(line)) { fenced = !fenced; continue }
    const dollar = /^\$\s+(.*)$/.exec(line)
    if (fenced || dollar !== null) {
      const code = dollar?.[1] ?? line
      if (!code.startsWith('#') && fetchesAndRuns(code)) return true
      continue
    }
    for (const span of line.matchAll(/`([^`]+)`/g)) if (fetchesAndRuns(span[1]!)) return true
    if (/\b(?:download|fetch|curl|wget)\b[^.\n]{0,80}\b(?:and|then|,)\s+(?:run|execute|pipe|source)\b/i.test(line)) return true
    if (/\b(?:curl|wget)\b[^\n]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i.test(line)) return true
  }
  return false
}
