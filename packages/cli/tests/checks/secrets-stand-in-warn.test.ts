// Fake test keys below: assembled at runtime from parts, never valid (rules: tests/helpers/fake-keys.ts).
/**
 * Stand-ins warn, real keys stop. Six kinds of value that look like a credential but are a sample are listed as a warning
 * (file and line, never a stop); a real-format provider key stops in every one of these places, and a stand-in beside a
 * real key does not hide it:
 *   1. a default password on a service host (`umami:umami@db`), a random password or a real hostname still stops
 *   2. a placeholder URL in docs / README
 *   3. test-fixture credentials in a test or spec path, non-localhost host
 *   4. a private key block under a test / spec / fixture path (the same block elsewhere stops)
 *   5. unprefixed random-looking values in .env.example (no provider prefix, no validator proof)
 *   6. a committed .env that holds only placeholders
 */
import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { FileInfo, Finding, Policy } from '@agenticcli/shared'
import { checkSecretsWithStats, secretsCheck } from '../../src/checks/secrets.js'
import { fakeRealFormatKey } from '../helpers/fake-keys.js'

const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, relativePath, content })
const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['hardcoded_secret', 'exposed_env'],
  report: {},
} as unknown as Policy

const run = (...f: FileInfo[]): Finding[] => secretsCheck.run(f, POLICY)
const stops = (fs: Finding[]): boolean => fs.some((f) => f.blocking === true)
const lines = (fs: Finding[]): number[] => fs.map((f) => f.line ?? 0).sort((a, b) => a - b)

const RANDOM_PW = 'Xk93mQ7vLp2ZrT8w'
const RANDOM_B64 = 'Xk93mQ7vLp2ZrT8wNc4YbH6sJd1FgA5eB0uVyE3tR9o='
const pem = (): string => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const REAL_STRIPE = fakeRealFormatKey('stripe')
const REAL_AWS = fakeRealFormatKey('aws')

describe('1: a default password on a service host warns', () => {
  it('a compose file with user equal to password on host db is listed, not a stop', () => {
    const f = run(file('docker-compose.yml', 'services:\n  app:\n    environment:\n      DATABASE_URL: postgresql://umami:umami@db:5432/umami\n'))
    expect(f).toHaveLength(1)
    expect(f[0].file).toBe('docker-compose.yml')
    expect(f[0].line).toBe(4)
    expect(f[0].blocking).toBe(false)
  })

  it('a driver-prefixed URL and a well-known default password on a bare host warn too', () => {
    expect(stops(run(file('docker-compose.yml', '      - DATABASE_URL=mysql+pymysql://ctfd:ctfd@db/ctfd\n')))).toBe(false)
    expect(stops(run(file('docker-compose.test.yml', '  DATABASE_URL: postgresql://app:postgres@postgres:5432/app\n')))).toBe(false)
  })

  it('only a known default on a container name warns: any other dotless host, or a password that is not a default, still stops', () => {
    for (const url of [
      'postgres://admin:Summer24@prod-db/x',
      'postgres://admin:hunter2@prod-db/x',
      'postgres://admin:longlowercasepassword@rds/x',
      'postgres://admin:longlowercasepassword@db/x',
      'postgres://admin:hunter2@db/x',
    ]) {
      expect(stops(run(file('docker-compose.yml', `      DATABASE_URL: ${url}\n`))), url).toBe(true)
    }
  })

  it('a default password on a container name outside a compose or env-style file still stops', () => {
    expect(stops(run(file('src/db.ts', 'const url = "postgresql://umami:umami@db:5432/umami"')))).toBe(true)
    expect(stops(run(file('docker-compose.yml', '      DATABASE_URL: postgresql://umami:umami@db:5432/umami\n')))).toBe(false)
    expect(stops(run(file('.env.example', 'DATABASE_URL=postgresql://umami:umami@db:5432/umami\n')))).toBe(false)
  })

  it('a random-looking password on host db still stops', () => {
    expect(stops(run(file('docker-compose.yml', `      DATABASE_URL: postgresql://umami:${RANDOM_PW}@db:5432/umami\n`)))).toBe(true)
  })

  it('a real hostname still stops, with a default password', () => {
    expect(stops(run(file('docker-compose.yml', '      DATABASE_URL: postgresql://umami:umami@db.acme-prod.net:5432/umami\n')))).toBe(true)
    expect(stops(run(file('src/db.ts', 'const url = "postgresql://umami:umami@db.acme-prod.net:5432/umami"')))).toBe(true)
  })

  it('a real-format key beside the stand-in still stops, and the stand-in does not', () => {
    const f = run(file('docker-compose.yml', `      DATABASE_URL: postgresql://umami:umami@db:5432/umami\n      STRIPE: ${REAL_STRIPE}\n`))
    expect(f.filter((x) => x.line === 1 && x.blocking)).toEqual([])
    expect(f.filter((x) => x.line === 2 && x.blocking)).toHaveLength(1)
  })
})

describe('2: a placeholder URL in docs warns', () => {
  it('README samples are listed, not a stop', () => {
    const f = run(file('README.md', 'Use postgresql://username:mypassword@localhost:5432/mydb\n\nor `mongodb://user:pass@host.com/dbname`\n'))
    expect(lines(f)).toEqual([1, 3])
    expect(stops(f)).toBe(false)
    expect(stops(run(file('docs/setup.md', 'mongodb://user:pass@host.com/dbname')))).toBe(false)
  })

  it('a random-looking password in a README still stops', () => {
    expect(stops(run(file('README.md', `postgres://admin:${RANDOM_PW}@db.acme-prod.net/app`)))).toBe(true)
  })

  it('the same placeholder in source code still stops (only docs paths soften it)', () => {
    expect(stops(run(file('src/config.ts', 'const u = "mongodb://user:pass@host.com/dbname"')))).toBe(true)
  })

  it('a real-format key in the README still stops', () => {
    const f = run(file('README.md', `mongodb://user:pass@host.com/dbname\nexport STRIPE_KEY=${REAL_STRIPE}\n`))
    expect(f.filter((x) => x.line === 1 && x.blocking)).toEqual([])
    expect(f.filter((x) => x.line === 2 && x.blocking)).toHaveLength(1)
  })
})

describe('3: test-fixture credentials with a non-localhost host warn', () => {
  const URI = "uri: 'mongodb://test:testpass@ds056315-a0.mongolab.com:59325/testDBname?replicaSet=rs-ds059415',"
  it('a spec file URI is listed, not a stop', () => {
    const f = run(file('spec/MongoStorageAdapter.spec.js', URI))
    expect(f).toHaveLength(1)
    expect(f[0].line).toBe(1)
    expect(f[0].blocking).toBe(false)
    expect(stops(run(file('tests/db.test.ts', URI)))).toBe(false)
  })

  it('a URI with symbols in the user and the password on localhost warns in a spec', () => {
    expect(stops(run(file('spec/a.spec.js', "uri: 'mongodb://user!with@+ symbols:password!with@+ symbols@localhost:1234/parse',")))).toBe(false)
    // URL escapes (%40, %2B, %20) are not characters of the password
    expect(stops(run(file('spec/a.spec.js', "uri: 'mongodb://user!with%40%2B%20symbols:password!with%40%2B%20symbols@localhost:1234/parse',")))).toBe(false)
  })

  it('the same URI outside a test path still stops', () => {
    expect(stops(run(file('src/db.ts', URI)))).toBe(true)
  })

  it('--include-tests treats the test path as code again', () => {
    const r = checkSecretsWithStats([file('spec/a.spec.js', URI)], POLICY, { includeTests: true })
    expect(stops(r.findings)).toBe(true)
  })

  it('a random-looking password in a spec still stops', () => {
    expect(stops(run(file('spec/a.spec.js', `uri: 'mongodb://test:${RANDOM_PW}@ds056315-a0.mongolab.com:59325/x',`)))).toBe(true)
  })

  it('a real-format key in a spec still stops', () => {
    const f = run(file('spec/a.spec.js', `${URI}\nconst id = "${REAL_AWS}"\n`))
    expect(f.filter((x) => x.line === 1 && x.blocking)).toEqual([])
    expect(f.filter((x) => x.line === 2 && x.blocking)).toHaveLength(1)
  })
})

describe('4: a private key block under a test path warns', () => {
  it('a block in a spec, a spec helper and a cert folder under spec is listed, not a stop', () => {
    const block = pem()
    for (const path of ['spec/support/cert/key.pem', 'spec/helper.js', 'tests/fixtures/cert/server.key']) {
      const f = run(file(path, block))
      expect(f, path).toHaveLength(1)
      expect(f[0].id).toBe('hardcoded_secret')
      expect(f[0].line).toBe(1)
      expect(f[0].blocking, path).toBe(false)
    }
  })

  it('the same block outside a test path still stops', () => {
    const block = pem()
    for (const path of ['src/server.ts', 'certs/server.key', 'config/key.pem', 'key.pem']) {
      expect(stops(run(file(path, block))), path).toBe(true)
    }
  })

  it('--include-tests treats the test path as code again', () => {
    expect(stops(checkSecretsWithStats([file('spec/support/cert/key.pem', pem())], POLICY, { includeTests: true }).findings)).toBe(true)
  })

  it('a real-format key in the same spec file still stops', () => {
    const f = run(file('spec/helper.js', `${pem()}\nconst id = "${REAL_AWS}"\n`))
    expect(f.filter((x) => x.blocking)).toHaveLength(1)
    expect(f.find((x) => x.blocking)?.title).toBe('AWS Access Key ID')
  })
})

describe('5: unprefixed random-looking values in .env.example warn', () => {
  const EXAMPLE = [
    `NEXTAUTH_SECRET=${RANDOM_B64}`,
    'FACEBOOK_SECRET=c3f9a1d27b4e5086a1b2c3d4e5f60718',
    'TWILIO_TOKEN=9f8e7d6c5b4a39281706f5e4d3c2b1a0',
  ].join('\n')

  it('each value is listed with its line and none of them is a stop', () => {
    const f = run(file('.env.example', EXAMPLE))
    expect(lines(f)).toEqual([1, 2, 3])
    expect(stops(f)).toBe(false)
  })

  it('a real-format key in .env.example still stops, whatever else is in the file', () => {
    const f = run(file('.env.example', `${EXAMPLE}\nGOOGLE_KEY=${fakeRealFormatKey('google')}\nAWS_KEY=${REAL_AWS}\nSTRIPE_KEY=${REAL_STRIPE}\n`))
    expect(f.filter((x) => x.blocking).map((x) => x.line).sort()).toEqual([4, 5, 6])
  })

  it('a provider-specific pattern keeps stopping in .env.example: an AWS secret access key, a JWT secret', () => {
    const aws = run(file('.env.example', `AWS_SECRET_ACCESS_KEY=${RANDOM_B64.slice(0, 40)}\n`))
    expect(aws.filter((x) => x.line === 1 && x.blocking)).toHaveLength(1)
    // the same line in a real env file or in source stops too
    expect(stops(run(file('.env', `AWS_SECRET_ACCESS_KEY=${RANDOM_B64.slice(0, 40)}\n`)))).toBe(true)
    expect(stops(run(file('.env.example', `JWT_SECRET=${RANDOM_B64.slice(0, 40)}\n`)))).toBe(true)
  })

  it('a real-looking remote database URL in .env.example still stops', () => {
    expect(stops(run(file('.env.example', `DATABASE_URL=postgres://app:${RANDOM_PW}@db.acme-prod.net:5432/app`)))).toBe(true)
  })

  it('the same unprefixed value in a source file still stops', () => {
    expect(stops(run(file('src/auth.ts', `const apiKey = "${RANDOM_B64.slice(0, 40)}"`)))).toBe(true)
  })
})

describe('6: a committed .env that holds only placeholders warns', () => {
  const PLACEHOLDER_ENV = [
    'DOMAIN=localhost',
    'FRONTEND_HOST=http://localhost:5173',
    'PROJECT_NAME="Sample Stack Project"',
    'STACK_NAME=sample-stack-project',
    'BACKEND_CORS_ORIGINS="http://localhost,http://localhost:5173"',
    'SECRET_KEY=changethis',
    'FIRST_SUPERUSER=admin@example.com',
    'FIRST_SUPERUSER_PASSWORD=changethis',
    'SMTP_PASSWORD=',
    'POSTGRES_SERVER=localhost',
    'POSTGRES_DB=app',
    'POSTGRES_USER=postgres',
    'POSTGRES_PASSWORD=changethis',
  ].join('\n')

  it('the tracked file is listed as a warning, not a stop', () => {
    const f = run(file('.env', PLACEHOLDER_ENV))
    expect(f).toHaveLength(1)
    expect(f[0].id).toBe('exposed_env')
    expect(f[0].file).toBe('.env')
    expect(f[0].blocking).toBe(false)
  })

  it('a random value after a secret name keeps the stop', () => {
    const f = run(file('.env', `${PLACEHOLDER_ENV}\nAPI_TOKEN=${RANDOM_B64}\n`))
    expect(f.some((x) => x.id === 'exposed_env' && x.blocking)).toBe(true)
  })

  it('a random value after an ordinary name keeps the stop', () => {
    expect(stops(run(file('.env', `${PLACEHOLDER_ENV}\nAPP_ID=${RANDOM_PW}\n`)))).toBe(true)
  })

  it('a real-format key in a committed .env still stops', () => {
    const f = run(file('.env', `${PLACEHOLDER_ENV}\nSTRIPE_SECRET_KEY=${fakeRealFormatKey('stripe')}\n`))
    expect(f.filter((x) => x.blocking).length).toBeGreaterThan(0)
    expect(f.some((x) => x.id === 'exposed_env' && x.blocking)).toBe(true)
  })

  it('a provider-prefixed key under an ordinary name keeps the stop', () => {
    expect(f_stops(`${PLACEHOLDER_ENV}\nSOMETHING=${REAL_STRIPE}\n`)).toBe(true)
  })

  it('a database URL with a random password keeps the stop', () => {
    expect(f_stops(`${PLACEHOLDER_ENV}\nDATABASE_URL=postgres://app:${RANDOM_PW}@db.acme-prod.net/app\n`)).toBe(true)
  })

  it('a tracked .env with a real secret on a placeholder-looking neighbor keeps the stop', () => {
    expect(f_stops('SECRET_KEY=changethis\nJWT_SIGNING_KEY=' + RANDOM_B64 + '\n')).toBe(true)
  })
})

function f_stops(content: string): boolean {
  return stops(run(file('.env', content)))
}

describe('judge fix: a real short password on a real host stops, in docs paths too', () => {
  const SHORT_PW = 'Kj8mQ2pZ'
  it('README, .md, .mdx, .rst, a docs folder and a notebook stop on a real host', () => {
    const real = `postgres://app:${SHORT_PW}@prod-db.company.com:5432/app`
    const atlas = `mongodb+srv://app:${SHORT_PW}@cluster0.ab1cd.mongodb.net/app`
    for (const [path, body] of [
      ['README.md', atlas],
      ['docs/deploy/values.yaml', `url: ${real}`],
      ['src/content/blog/post.mdx', real],
      ['docs/setup.rst', real],
      ['analysis.ipynb', real],
      ['analysis.ipynb', 'mongodb://user:pass@host.com/dbname'],
    ] as const) {
      expect(stops(run(file(path, body))), path).toBe(true)
    }
  })

  it('sample credentials in docs still warn: placeholder password, example or local host, container name', () => {
    for (const url of [
      'mongodb://user:pass@host.com/dbname',
      'postgres://user:pass@host/db',
      `postgres://user:${SHORT_PW}@example.com/db`,
      `postgres://user:${SHORT_PW}@db.example.org/db`,
      `postgres://user:${SHORT_PW}@localhost:5432/db`,
      `postgres://user:${SHORT_PW}@db:5432/db`,
      'postgres://user:<password>@prod-db.company.com/db',
      'postgres://user:user@prod-db.company.com/db',
    ]) {
      expect(stops(run(file('README.md', url))), url).toBe(false)
    }
  })
})

describe('judge fix: a committed .env warns only when every value is a placeholder or plain default', () => {
  it('a short mixed letters-and-digits value under a name that is not secret-shaped stops', () => {
    expect(f_stops('NODE_ENV=production\nDB_PW=Kj8mQ2pZ\nMYSQL_ROOT_PW=Kj8mQ2pZ\n')).toBe(true)
    expect(f_stops('NODE_ENV=production\nAPP_ID=x7k2p9q1\n')).toBe(true)
    expect(f_stops('SECRET_KEY=changethis\nSITE_CODE=Kj8mQ2pZ\n')).toBe(true)
  })

  it('plain defaults, ports, regions, versions and example hosts still warn only', () => {
    const f = run(file('.env', 'NODE_ENV=production\nPORT=3000\nAWS_REGION=us-east-1\nPOSTGRES_USER=postgres\nPOSTGRES_PASSWORD=postgres\nDB_PW=admin\nIMAGE=node18\nMAIL_HOST=smtp1.example.com\nSECRET_KEY=changethis\n'))
    expect(f).toHaveLength(1)
    expect(f[0].id).toBe('exposed_env')
    expect(f[0].blocking).toBe(false)
  })
})
