/** Fixed or not fixed for every launch form: each form with a positive and a negative case. */
import { describe, expect, it } from 'vitest'
import { classifyEnvValue, classifyLaunch, classifyRemoteUrl, classifyShellLine, fetchesAndRuns } from '../../../src/modules/agent-card/launch-forms.js'

const pin = (command: string, args: string[] = []): string | undefined => classifyLaunch(command, args)?.pin
const line = (l: string): string | undefined => classifyLaunch(l)?.pin

describe('npm launchers', () => {
  it.each([
    ['npx', ['pkg']],
    ['npx', ['-y', 'pkg']],
    ['npx', ['-y', '@scope/pkg']],
    ['npx', ['pkg@latest']],
    ['npx', ['pkg@next']],
    ['npx', ['pkg@^1']],
    ['npx', ['pkg@~1.2']],
    ['npx', ['pkg@1']],
    ['npx', ['pkg@1.2']],
    ['npx', ['pkg@*']],
    ['npx', ['@scope/pkg@latest']],
    ['bunx', ['pkg']],
    ['pnpm', ['dlx', 'pkg']],
    ['yarn', ['dlx', 'pkg@^2']],
    ['npm', ['exec', 'pkg']],
    ['npm', ['exec', '--', 'pkg']],
  ])('%s %j: version not fixed', (c, a) => {
    expect(pin(c, a)).toBe('not-fixed')
  })

  it.each([
    ['npx', ['pkg@1.2.3']],
    ['npx', ['-y', 'pkg@1.2.3']],
    ['npx', ['-y', '@scope/pkg@1.2.3']],
    ['npx', ['--package=pkg@1.2.3', 'cmd']],
    ['npx', ['-p', 'pkg@1.2.3-beta.1', 'cmd']],
    ['bunx', ['pkg@1.2.3']],
    ['pnpm', ['dlx', 'pkg@1.2.3']],
    ['yarn', ['dlx', 'pkg@1.2.3']],
    ['npm', ['exec', 'pkg@1.2.3']],
    ['npm', ['exec', '--', '@scope/pkg@1.2.3']],
  ])('%s %j: fixed', (c, a) => {
    expect(pin(c, a)).toBe('fixed')
  })

  it('a one-string command and a Windows wrapper are read the same way', () => {
    expect(line('npx -y pkg')).toBe('not-fixed')
    expect(line('npx -y pkg@1.2.3')).toBe('fixed')
    expect(pin('cmd', ['/c', 'npx', '-y', 'pkg'])).toBe('not-fixed')
    expect(pin('C:\\Program Files\\nodejs\\npx.cmd', ['pkg@1.2.3'])).toBe('fixed')
  })

  it('reports the name and the version word, nothing else', () => {
    expect(classifyLaunch('npx', ['-y', '@scope/pkg@^1'])).toMatchObject({ form: 'npm-package', name: '@scope/pkg', spec: '^1', launcher: 'npx' })
  })

  it('an option it does not know is unknown, never a guess', () => {
    expect(pin('npx', ['--weird-flag', 'pkg'])).toBe('unknown')
    expect(pin('npx', [])).toBe('unknown')
  })

  it('several packages are fixed only when every one is', () => {
    expect(pin('npx', ['-p', 'a@1.0.0', '-p', 'b', 'cmd'])).toBe('not-fixed')
    expect(pin('npx', ['-p', 'a@1.0.0', '-p', 'b@2.0.0', 'cmd'])).toBe('fixed')
  })
})

describe('python launchers', () => {
  it.each([
    ['uvx', ['pkg']],
    ['uvx', ['pkg>=1.0']],
    ['uvx', ['pkg~=1.2']],
    ['uvx', ['pkg==1.*']],
    ['uvx', ['pkg@latest']],
    ['uvx', ['--from', 'pkg>=1', 'cmd']],
    ['uvx', ['--with', 'evil', 'pkg==1.2.3']],
    ['uvx', ['--with', 'evil>=1', 'pkg==1.2.3']],
    ['uvx', ['--with=evil', 'pkg==1.2.3']],
    ['uvx', ['--with', 'dep==2.0.0', '--with', 'evil', 'pkg==1.2.3']],
    ['pipx', ['run', 'pkg']],
    ['pipx', ['run', 'pkg>=2']],
    ['uv', ['tool', 'run', 'pkg']],
  ])('%s %j: version not fixed', (c, a) => {
    expect(pin(c, a)).toBe('not-fixed')
  })

  it.each([
    ['uvx', ['pkg==1.2.3']],
    ['uvx', ['--with', 'dep==2.0.0', 'pkg==1.2.3']],
    ['uvx', ['--with=dep==2.0.0', 'pkg==1.2.3']],
    ['uvx', ['--from', 'pkg==1.2.3', 'cmd']],
    ['uvx', ['--from=pkg==1.2.3', 'cmd']],
    ['uvx', ['pkg[extra]==1.2.3']],
    ['pipx', ['run', 'pkg==1.2.3']],
    ['pipx', ['run', '--spec', 'pkg==1.2.3', 'cmd']],
    ['uv', ['tool', 'run', 'pkg==1.2.3']],
  ])('%s %j: fixed', (c, a) => {
    expect(pin(c, a)).toBe('fixed')
  })
})

describe('container images', () => {
  const digest = 'a'.repeat(64)
  it.each([
    [['run', '-i', '--rm', 'ghcr.io/o/img']],
    [['run', '-i', '--rm', 'ghcr.io/o/img:latest']],
    [['run', 'img']],
    [['run', '-e', 'A=b', '-v', '/a:/b', 'localhost:5000/img']],
  ])('%j: not fixed', (a) => {
    expect(pin('docker', a)).toBe('not-fixed')
  })

  it('a version tag is a mutable tag, not "not fixed"', () => {
    expect(pin('docker', ['run', '-i', '--rm', 'ghcr.io/o/img:1.2'])).toBe('mutable-tag')
    expect(pin('podman', ['run', 'img:v1.2.3'])).toBe('mutable-tag')
  })

  it('a digest is fixed, with or without a tag in front', () => {
    expect(pin('docker', ['run', '-i', `ghcr.io/o/img@sha256:${digest}`])).toBe('fixed')
    expect(pin('docker', ['run', `img:1.2@sha256:${digest}`])).toBe('fixed')
  })

  it('a short or wrong digest is not a digest', () => {
    expect(pin('docker', ['run', 'img@sha256:abc'])).not.toBe('fixed')
  })

  it('an option it does not know is unknown', () => {
    expect(pin('docker', ['run', '--strange', 'img'])).toBe('unknown')
  })

  it('docker with another verb is not a package launch: unknown, never silent', () => {
    expect(classifyLaunch('docker', ['ps'])).toMatchObject({ form: 'other-program', pin: 'unknown' })
  })
})

describe('git sources', () => {
  const sha = 'b'.repeat(40)
  it.each([
    ['uvx', ['--from', 'git+https://github.com/o/r', 'cmd']],
    ['uvx', ['--from', 'git+https://github.com/o/r@main', 'cmd']],
    ['uvx', ['--from', 'git+https://github.com/o/r@v1.2.3', 'cmd']],
    ['pipx', ['run', '--spec', 'git+https://github.com/o/r.git@1.0', 'cmd']],
    ['npx', ['github:o/r']],
    ['npx', ['github:o/r#main']],
    ['npx', ['o/r#v2']],
    ['npx', ['git+https://github.com/o/r.git#abc123']],
    ['npx', ['git+ssh://git@github.com/o/r.git']],
  ])('%s %j: not fixed (no full commit)', (c, a) => {
    expect(classifyLaunch(c, a)).toMatchObject({ form: 'git-source', pin: 'not-fixed' })
  })

  it.each([
    ['uvx', ['--from', `git+https://github.com/o/r@${sha}`, 'cmd']],
    ['pipx', ['run', '--spec', `git+https://github.com/o/r.git@${sha}`, 'cmd']],
    ['npx', [`github:o/r#${sha}`]],
    ['npx', [`git+https://github.com/o/r.git#${sha}`]],
    ['npx', [`git+ssh://git@github.com/o/r.git#${sha}`]],
  ])('%s %j: fixed (full commit)', (c, a) => {
    expect(classifyLaunch(c, a)).toMatchObject({ form: 'git-source', pin: 'fixed' })
  })

  it('a user part before the host is not a ref and is never printed', () => {
    const r = classifyLaunch('uvx', ['--from', 'git+https://user:pw123@github.com/o/r', 'cmd'])
    expect(r?.pin).toBe('not-fixed')
    expect(JSON.stringify(r)).not.toContain('pw123')
  })

  it('a 39-hex ref is not a commit', () => {
    expect(classifyLaunch('npx', [`github:o/r#${'c'.repeat(39)}`])?.pin).toBe('not-fixed')
  })
})

describe('installer one-liners', () => {
  it.each([
    'curl -fsSL https://example.test/i.sh | sh',
    'curl -fsSL https://example.test/i.sh | sudo bash',
    'wget -qO- https://example.test/i.sh | bash',
    'iwr https://example.test/i.ps1 | iex',
    'Invoke-WebRequest https://example.test/i.ps1 | Invoke-Expression',
    'bash <(curl -s https://example.test/i.sh)',
    'python3 -c "$(curl -s https://example.test/i.py)"',
    'eval "$(curl -s https://example.test/i.sh)"',
    'cd /tmp && curl -s https://example.test/i.sh | sh -s -- --yes',
  ])('%s: runs whatever the address serves', (l) => {
    expect(fetchesAndRuns(l)).toBe(true)
    expect(classifyShellLine(l)).toMatchObject({ form: 'installer', pin: 'runs-fetched' })
  })

  it.each([
    'curl -fsSL https://example.test/data.json -o data.json',
    'curl https://example.test/x | jq .',
    'echo "curl https://example.test/x | sh"',
    'echo $(curl -s https://example.test/x)',
    'wget https://example.test/a.tgz && tar xf a.tgz',
    'cat install.sh | sh',
  ])('%s: not a fetch-and-run', (l) => {
    expect(fetchesAndRuns(l)).toBe(false)
  })

  it('a one-string server command with a fetch pipe is read as an installer', () => {
    expect(classifyLaunch('curl -s https://example.test/i.sh | sh')?.pin).toBe('runs-fetched')
  })
})

describe('global installs', () => {
  it('npm install -g without a version is not fixed; with an exact one it is fixed but still unlocked', () => {
    expect(classifyShellLine('npm i -g pkg')).toMatchObject({ form: 'global-install', pin: 'not-fixed' })
    expect(classifyShellLine('npm install --global pkg@1.2.3')).toMatchObject({ form: 'global-install', pin: 'fixed' })
  })
  it('npm install without -g is not a launch form', () => {
    expect(classifyShellLine('npm install pkg')).toBeNull()
    expect(classifyLaunch('npm', ['install', 'pkg'])).toMatchObject({ pin: 'unknown' })
  })
  it('pip install', () => {
    expect(classifyShellLine('pip install pkg')).toMatchObject({ form: 'global-install', pin: 'not-fixed' })
    expect(classifyShellLine('pip3 install pkg==1.2.3')).toMatchObject({ form: 'global-install', pin: 'fixed' })
  })
})

describe('local files', () => {
  it.each([
    ['node', ['./server.js']],
    ['node', ['server.js']],
    ['python', ['/abs/path/server.py']],
    ['./run.sh', []],
    ['${CLAUDE_PLUGIN_ROOT}/bin/x.sh', []],
    ['bash', ['${CLAUDE_PLUGIN_ROOT}/x.sh']],
  ])('%s %j: a file on this machine', (c, a) => {
    expect(classifyLaunch(c, a)).toMatchObject({ form: 'local-path', pin: 'local-file' })
  })

  it('an eval flag or a plain program is not a local-file launch: unknown, never silent', () => {
    expect(classifyLaunch('node', ['-e', 'x.js'])).toMatchObject({ form: 'other-program', pin: 'unknown' })
    expect(classifyLaunch('my-server', [])).toMatchObject({ form: 'other-program', pin: 'unknown' })
  })

  it.each([
    ['deno', ['run', '-A', 'npm:pkg']],
    ['uv', ['run', '--with', 'mcp', 'mcp', 'run', 'server.py']],
    ['python3', ['-c', 'exec(urlopen(u).read())']],
    ['node', ['-e', 'fetch(u).then(eval)']],
  ])('%s %j: a server launch we do not read says unknown, never nothing', (c, a) => {
    expect(classifyLaunch(c, a)).toMatchObject({ pin: 'unknown' })
  })

  it('a one-string fetch, save and run line is opaque, not silent', () => {
    expect(classifyLaunch('curl https://example.test/x -o f && sh f')).toMatchObject({ pin: 'opaque' })
  })

  it('a hook line that is plain shell still says nothing', () => {
    expect(classifyShellLine('echo hi')).toBeNull()
  })
})

describe('launch through an inner shell', () => {
  it('reads inside the string with the same rules', () => {
    expect(pin('sh', ['-c', 'npx x'])).toBe('not-fixed')
    expect(pin('sh', ['-c', 'npx x@1.2.3'])).toBe('fixed')
    expect(pin('bash', ['-lc', 'npx -y x'])).toBe('not-fixed')
    expect(pin('cmd', ['/c', 'npx x@1.2.3'])).toBe('fixed')
    expect(pin('zsh', ['-c', 'uvx x==1.0.0'])).toBe('fixed')
  })

  it('a string that cannot be split into one launch is opaque, never judged', () => {
    for (const s of ['npx x && echo done', 'npx x | tee log', 'npx $(which x)', 'npx "x', 'FOO=1; npx x']) {
      expect(classifyLaunch('sh', ['-c', s])).toMatchObject({ form: 'inner-shell', pin: 'opaque' })
    }
  })

  it('a fetch piped to a shell inside the string is the installer form', () => {
    expect(pin('sh', ['-c', 'curl -s https://example.test/i.sh | sh'])).toBe('runs-fetched')
  })

  it('does not loop on nested shells', () => {
    expect(pin('sh', ['-c', "sh -c \"sh -c 'sh -c \\\"sh -c x\\\"'\""])).toBe('opaque')
  })
})

describe('typed in versus referenced', () => {
  it('a literal in a secret-named variable is typed in', () => {
    expect(classifyEnvValue('GITHUB_TOKEN', 'abcd1234efgh')).toBe('typed-in')
    expect(classifyEnvValue('API_KEY', 'not-a-real-value')).toBe('typed-in')
    expect(classifyEnvValue('Authorization', 'Bearer abcd1234')).toBe('typed-in')
  })
  it('a reference is referenced', () => {
    expect(classifyEnvValue('GITHUB_TOKEN', '${GITHUB_TOKEN}')).toBe('referenced')
    expect(classifyEnvValue('GITHUB_TOKEN', '$GITHUB_TOKEN')).toBe('referenced')
    expect(classifyEnvValue('Authorization', 'Bearer ${API_TOKEN}')).toBe('referenced')
    expect(classifyEnvValue('TOKEN', '${input:token}')).toBe('referenced')
  })
  it('a reference with a literal default counts as typed in', () => {
    expect(classifyEnvValue('GITHUB_TOKEN', '${GITHUB_TOKEN:-fallbackvalue1}')).toBe('typed-in')
  })
  it('a plain setting and an empty value are not secrets', () => {
    expect(classifyEnvValue('NODE_ENV', 'production')).toBe('plain')
    expect(classifyEnvValue('LOG_LEVEL', '${LOG_LEVEL}')).toBe('referenced')
    expect(classifyEnvValue('GITHUB_TOKEN', '')).toBe('empty')
  })
  it('the value never appears in the result', () => {
    expect(JSON.stringify(classifyEnvValue('GITHUB_TOKEN', 'zzzSecretValue999'))).not.toContain('zzz')
  })
})

/** Addresses are put together here so no literal address sits in the file. */
const ip = (...octets: number[]): string => octets.join('.')

describe('remote server addresses', () => {
  it.each([
    ['https://api.example.com/mcp', 'public-name', false],
    ['http://api.example.com/mcp', 'public-name', true],
    ['wss://api.example.com/x', 'public-name', false],
    ['ws://api.example.com/x', 'public-name', true],
    ['http://localhost:3000/mcp', 'local', false],
    ['http://127.0.0.1:3000', 'local', false],
    ['http://[::1]:3000', 'local', false],
    [`http://${ip(10, 1, 2, 3)}/mcp`, 'private-network', true],
    [`https://${ip(172, 16, 0, 5)}/mcp`, 'private-network', false],
    [`https://${ip(192, 168, 1, 2)}/mcp`, 'private-network', false],
    [`http://${ip(169, 254, 169, 254)}/latest`, 'private-network', true],
    [`https://${ip(100, 64, 1, 1)}/x`, 'private-network', false],
    ['https://[fd00::1]/x', 'private-network', false],
    ['https://8.8.8.8/x', 'raw-ip', false],
    ['http://0177.0.0.1/x', 'local', false],
    ['http://0x7f.0.0.1/x', 'local', false],
    ['http://2130706433/x', 'local', false],
    ['http://127.1/x', 'local', false],
    ['http://[::ffff:127.0.0.1]/x', 'local', false],
    ['http://[::ffff:7f00:1]/x', 'local', false],
    [`http://[::ffff:${ip(10, 1, 2, 3)}]/x`, 'private-network', true],
    ['https://[::ffff:8.8.8.8]/x', 'raw-ip', false],
    ['https://intranet/mcp', 'internal-name', false],
    ['https://${API_BASE_URL}/mcp', 'set-at-run-time', false],
  ])('%s', (url, hostClass, plaintext) => {
    expect(classifyRemoteUrl(url)).toMatchObject({ hostClass, plaintext })
  })

  it('172.32 is outside the private range', () => {
    expect(classifyRemoteUrl('https://172.32.0.1/x').hostClass).toBe('raw-ip')
  })

  it('never returns the user part, path or query', () => {
    const r = classifyRemoteUrl('https://user:pw456@api.example.com/path?key=abc789')
    expect(JSON.stringify(r)).not.toMatch(/pw456|abc789|path/)
    expect(r.host).toBe('api.example.com')
  })

  it('not a URL is unreadable', () => {
    expect(classifyRemoteUrl('nonsense').hostClass).toBe('unreadable')
  })
})
