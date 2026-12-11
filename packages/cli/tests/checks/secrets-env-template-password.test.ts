/**
 * A random-looking value on a password-named variable in an env template gives a warning (never a stop).
 * Placeholders and plain defaults in a template give nothing. The values are built at run time.
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { secretsCheck } from '../../src/checks/secrets.js'

const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['hardcoded_secret', 'exposed_env'],
  report: {},
} as unknown as Policy

const RANDOM = ['x7Kp9', 'mQ2vL', '4nR8t', 'Z'].join('')
const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, relativePath, content })
const run = (relativePath: string, content: string) => secretsCheck.run([file(relativePath, content)], POLICY)

describe('password-like value in an env template', () => {
  it('DB_PASSWORD and POSTGRES_PASSWORD with a random 16-character value warn, and do not stop', () => {
    const found = run('.env.example', `DB_PASSWORD=${RANDOM}\nPOSTGRES_PASSWORD=${RANDOM}\n`)
    expect(found.map((f) => [f.line, f.severity, f.blocking])).toEqual([[1, 'medium', false], [2, 'medium', false]])
    expect(JSON.stringify(found)).not.toContain(RANDOM)
  })
  it('also for .env.sample and .env.template', () => {
    for (const name of ['.env.sample', '.env.template']) expect(run(name, `DB_PASSWORD=${RANDOM}\n`)).toHaveLength(1)
  })
  it('a placeholder, a plain default, an empty value or a reference gives nothing', () => {
    const body = ['DB_PASSWORD=change-me', 'POSTGRES_PASSWORD=postgres', 'MYSQL_PASSWORD=', 'APP_PASSWORD=${DB_PASSWORD}', 'NEXT_PUBLIC_PASSWORD_HINT=' + RANDOM].join('\n') + '\n'
    expect(run('.env.example', body)).toEqual([])
  })
  it('a variable that is not password-named gives nothing here', () => {
    expect(run('.env.example', `APP_NAME=${RANDOM}\n`)).toEqual([])
  })
})
