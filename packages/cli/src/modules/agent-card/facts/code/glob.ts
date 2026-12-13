/**
 * A wildcard match that cannot blow up: it walks the text once per pattern piece (a table), never backtracking, so the time is
 * (pieces x text length) however many wildcards a hostile file holds. `*` matches any run of characters except `/`, `**` matches
 * any run, and (when asked) `?` matches one character except `/`. Everything else matches itself.
 */
type Piece = { kind: 'lit'; c: string } | { kind: 'star' } | { kind: 'any' } | { kind: 'one' }

function pieces(pattern: string, questionMark: boolean): Piece[] {
  const out: Piece[] = []
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!
    if (c === '*') {
      let j = i
      while (pattern[j + 1] === '*') j++
      const run = j - i + 1
      const last = out[out.length - 1]
      // Runs of stars next to each other fold into one piece ("any" wins).
      if (last !== undefined && (last.kind === 'star' || last.kind === 'any')) {
        if (run >= 2) out[out.length - 1] = { kind: 'any' }
      } else out.push(run >= 2 ? { kind: 'any' } : { kind: 'star' })
      i = j
    } else if (c === '?' && questionMark) out.push({ kind: 'one' })
    else out.push({ kind: 'lit', c })
  }
  return out
}

export function globMatch(pattern: string, text: string, opts: { questionMark?: boolean } = {}): boolean {
  const ps = pieces(pattern, opts.questionMark === true)
  // ok[j] = the pieces so far can match text[0..j)
  let ok = new Array<boolean>(text.length + 1).fill(false)
  ok[0] = true
  for (const p of ps) {
    const next = new Array<boolean>(text.length + 1).fill(false)
    if (p.kind === 'lit' || p.kind === 'one') {
      for (let j = 0; j < text.length; j++) {
        if (ok[j] && (p.kind === 'lit' ? text[j] === p.c : text[j] !== '/')) next[j + 1] = true
      }
    } else {
      // star: from a reachable spot, extend over any characters (not "/" for a single star).
      let open = false
      for (let j = 0; j <= text.length; j++) {
        if (j > 0 && p.kind === 'star' && text[j - 1] === '/') open = false
        if (ok[j]) open = true
        next[j] = open
      }
    }
    ok = next
  }
  return ok[text.length]!
}
