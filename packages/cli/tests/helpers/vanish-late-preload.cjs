// Test-only preload (NODE_OPTIONS=--require): removes the scan folder (env SG_VANISH_DIR) right before the first
// mkdir of the report folder, i.e. after the scan's own "folder still there" check has passed. Reproduces a folder
// removed in the one gap between that check and the report writes (bug: a recursive mkdir of a relative path never ends).
const fs = require('node:fs')
const fsp = fs.promises
const dir = process.env.SG_VANISH_DIR
const orig = fsp.mkdir
let done = false
fsp.mkdir = function (p, ...rest) {
  if (!done && dir && /\.shipguard[\\/]reports/.test(String(p))) {
    done = true
    fs.rmSync(dir, { recursive: true, force: true })
  }
  return orig.call(this, p, ...rest)
}
