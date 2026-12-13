/** Free checks over agent facts: env files in the project root. Only file names, modes and variable names are read, never a value. */
import { factCheck, type FreeCheck } from './fact-check.js'

export const FREE_ENV: readonly FreeCheck[] = [
  factCheck({
    id: 'keys.env-file-not-ignored', dimension: 'keys', basis: 'direct',
    practice: 'Keep env files out of git with a .gitignore line',
    key: 'env.file-not-ignored', bad: (v) => v === 'true',
    hit: {
      title: 'An env file in this project is not covered by the .gitignore, so it can be committed by mistake', severity: 'high',
      evidence: { path: '.gitignore', key: '.env' },
      fix: 'Add a line .env* to the .gitignore in the project root (and keep a .env.example with no real values if you want to share the names).',
    },
  }),
  factCheck({
    id: 'keys.env-public-prefix-secret-name', dimension: 'keys', basis: 'pattern',
    practice: 'Never give a secret a browser-visible variable name',
    key: 'env.public-prefix-secret-name', bad: (v) => v === 'true',
    hit: {
      title: 'An env variable has a browser-visible prefix (such as NEXT_PUBLIC_) and a secret-style name, so its value may ship to every visitor', severity: 'high',
      evidence: { path: '.env' },
      fix: 'Rename the variable without the public prefix and read it only in server code, or remove it if it is not meant to be secret.',
    },
  }),
  factCheck({
    id: 'keys.env-file-mode-open', dimension: 'keys', basis: 'direct',
    practice: 'Keep env files private to you',
    key: 'env.file-mode-open', bad: (v) => v === 'true',
    hit: {
      title: 'An env file in this project can be read by other users on this machine', severity: 'medium',
      evidence: { path: '.env' },
      fix: 'Run chmod 600 on your env files so only you can read them.',
    },
  }),
  factCheck({
    id: 'keys.env-read-not-denied', dimension: 'keys', basis: 'direct',
    practice: 'Tell Claude Code not to read your env files',
    key: 'env.read-denied', bad: (v) => v === 'false',
    hit: {
      title: 'Nothing stops Claude Code from reading your .env file, so its secrets can end up in a chat', severity: 'medium',
      evidence: { path: '.claude/settings.json', key: 'permissions.deny' },
      fix: 'Add Read(./.env) and Read(./.env.*) to permissions.deny in your Claude Code settings.',
    },
  }),
]
