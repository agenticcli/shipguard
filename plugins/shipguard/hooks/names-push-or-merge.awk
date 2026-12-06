# Used by shipguard-gate.sh only when ShipGuard is not on PATH. Reads the Bash command text of a Claude Code hook
# (still JSON-escaped, as cut out of the hook input) on stdin.
# Exit 0 = the command RUNS git push, git merge or gh pr merge: the word is the git subcommand (after git's own options)
# or the gh pr subcommand, and the command starts at a command position (start of text, or after ; && || | & ( $( ` { ! or a newline).
# Exit 1 = it does not. Text inside quotes is data, not a command, so `git commit -m "fix push bug"` and `echo "git push"` are exit 1.
# Quoted text stays code when it is the argument of a shell -c option or of eval (sh -c "git push"), and $( ) and backticks
# inside double quotes stay code ("$(git push)").
# Best effort: this is the fallback for a machine without the CLI. With the CLI installed, shipguard gate does the parsing.
{ s = s $0 "\n" }
END {
  # 1. Undo the JSON string escapes.
  n = length(s); t = ""
  for (i = 1; i <= n; i++) {
    c = substr(s, i, 1)
    if (c == "\\" && i < n) {
      i++; d = substr(s, i, 1)
      if (d == "n") t = t "\n"
      else if (d == "t" || d == "r") t = t " "
      else if (d == "u") { t = t " "; i += 4 }
      else t = t d
    } else t = t c
  }

  # 2. Mask data. Every character of a quoted or escaped piece becomes "_"; code keeps its characters.
  # Stack of states: C top level, P $( ), N ( ), B backticks, D double quotes, S single quotes, K1 and K2 quoted code.
  n = length(t); sp = 0; st[0] = "C"; out = ""
  for (i = 1; i <= n; i++) {
    c = substr(t, i, 1); nx = substr(t, i + 1, 1); top = st[sp]
    if (top == "S") {
      if (c == "'") { sp--; out = out c } else out = out "_"
    } else if (top == "D") {
      if (c == "\\") { out = out "__"; i++ }
      else if (c == "\"") { sp--; out = out c }
      else if (c == "$" && nx == "(") { st[++sp] = "P"; out = out "$("; i++ }
      else if (c == "`") { st[++sp] = "B"; out = out c }
      else out = out "_"
    } else if (top == "K1" && c == "'") { sp--; out = out ")" }
    else if (top == "K2" && c == "\"") { sp--; out = out ")" }
    else if (top == "B" && c == "`") { sp--; out = out c }
    else if (c == "\\") {
      if (nx == "\n") out = out " "; else out = out "__"
      i++
    } else if (c == "'" || c == "\"") {
      if (out ~ /(^|[[:space:]])(-[A-Za-z]*c|eval)[[:space:]]*$/) { st[++sp] = (c == "'" ? "K1" : "K2"); out = out "(" }
      else { st[++sp] = (c == "'" ? "S" : "D"); out = out c }
    } else if (c == "$" && nx == "(") { st[++sp] = "P"; out = out "$("; i++ }
    else if (c == "`") { st[++sp] = "B"; out = out c }
    else if (c == "(") { st[++sp] = "N"; out = out c }
    else if (c == ")") { if (top == "P" || top == "N") sp--; out = out c }
    else out = out c
  }

  # 3. A push or merge at a command position.
  cp = "(^|[;&|(`{!\n]|(^|[[:space:]])(then|do|else|elif|time|command|exec|sudo|nice|nohup|builtin|env)[[:space:]])[[:space:]]*"
  asg = "([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*"
  end_ = "([^A-Za-z0-9_-]|$)"
  gitopt = "([[:space:]]+(-C|-c|--git-dir|--work-tree|--namespace|--exec-path)[[:space:]]+[^[:space:]]+|[[:space:]]+-[^[:space:]]*)*"
  git = cp asg "([^[:space:];&|()`]*/)?git" gitopt "[[:space:]]+(push|merge)" end_
  gh = cp asg "([^[:space:];&|()`]*/)?gh([[:space:]]+-[^[:space:]]*)*[[:space:]]+pr[[:space:]]+merge" end_
  r = 1
  if (out ~ git || out ~ gh) r = 0
  exit r
}
