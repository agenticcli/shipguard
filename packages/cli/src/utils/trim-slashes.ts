/**
 * `text` without its trailing `/` characters. A loop, not `replace(/\/+$/, '')`: that pattern tries every start of a long run of
 * slashes and so takes time quadratic in the run (seconds for 50,000 slashes in a rule taken from a settings file).
 */
export function trimTrailingSlashes(text: string): string {
  let end = text.length
  while (end > 0 && text.charCodeAt(end - 1) === 47) end--
  return end === text.length ? text : text.slice(0, end)
}
