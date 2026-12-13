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

  it('a one-string fetch, save and run line of the same file reads as fetch-and-run; other names stay opaque', () => {
    expect(classifyLaunch('curl https://example.test/x -o f && sh f')).toMatchObject({ pin: 'runs-fetched' })
    expect(classifyLaunch('curl https://example.test/x -o f && sh g')).toMatchObject({ pin: 'opaque' })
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

describe('options the classifier does not read leave a package launch "not judged"', () => {
  it.each([
    ['uvx', ['--with-requirements', 'req.txt', 'pkg==1.2.3']],
    ['uvx', ['--index-url', 'http://index.example.test/simple', 'pkg==1.2.3']],
    ['uvx', ['--index-url=http://index.example.test/simple', 'pkg==1.2.3']],
    ['uvx', ['--extra-index-url', 'https://index.example.test/simple', 'pkg==1.2.3']],
    ['uvx', ['--index', 'https://index.example.test/simple', 'pkg==1.2.3']],
    ['uvx', ['--env-file', 'vars.txt', 'pkg==1.2.3']],
    ['uvx', ['--some-new-option=1', 'pkg==1.2.3']],
    ['uvx', ['--some-new-option', 'pkg==1.2.3']],
    ['pipx', ['run', '--pip-args', '--index-url http://x.example.test', 'pkg==1.2.3']],
    ['pipx', ['run', '--pip-args=-r req.txt', 'pkg==1.2.3']],
    ['uv', ['tool', 'run', '--with-requirements', 'req.txt', 'pkg==1.2.3']],
  ])('%s %j: unknown', (c, a) => {
    expect(pin(c, a)).toBe('unknown')
  })

  it('an index over https and a plain interpreter choice keep an exact package fixed', () => {
    expect(pin('uvx', ['--index-url', 'https://index.example.test/simple', 'pkg==1.2.3'])).toBe('fixed')
    expect(pin('uvx', ['--python', '3.12', 'pkg==1.2.3'])).toBe('fixed')
  })

  it('every package input needs evidence: an unreadable --with or --from is unknown, not fixed', () => {
    expect(pin('uvx', ['--with', '', 'pkg==1.2.3'])).toBe('unknown')
    expect(pin('uvx', ['--with', '-r', 'pkg==1.2.3'])).toBe('unknown')
    expect(pin('uvx', ['--from', '$PKG', 'cmd'])).toBe('unknown')
  })
})

describe('containers with host-wide access are never "fixed"', () => {
  const img = `ghcr.io/o/img@sha256:${'a'.repeat(64)}`
  it.each([
    [['run', '--privileged', img]],
    [['run', '--privileged', '-v', '/:/host', img]],
    [['run', '-v', '/:/host:ro', img]],
    [['run', '--volume=/:/host', img]],
    [['run', '-v', '//:/host', img]],
    [['run', '--mount', 'type=bind,source=/,target=/host', img]],
    [['run', '--mount', 'type=bind,src=/,dst=/host', img]],
    [['run', '--mount=type=bind,source=/,target=/host', img]],
    [['run', '-v', '/var/run/docker.sock:/var/run/docker.sock', img]],
    [['run', '--pid=host', img]],
    [['run', '--pid', 'host', img]],
    [['run', '--cap-add', 'SYS_ADMIN', img]],
    [['run', '--cap-add=ALL', img]],
  ])('%j: not fixed', (a) => {
    const r = classifyLaunch('docker', a)
    expect(r?.pin).toBe('unknown')
    expect(r?.reason).toMatch(/host/)
  })

  it('a loose image stays as it was, and an ordinary mount does not change a digest', () => {
    expect(pin('docker', ['run', '--privileged', 'ghcr.io/o/img:1.2'])).toBe('mutable-tag')
    expect(pin('docker', ['run', '-v', '/home/me/data:/data', img])).toBe('fixed')
    expect(pin('docker', ['run', '--cap-add', 'NET_BIND_SERVICE', img])).toBe('fixed')
  })
})

describe('a pipe into a shell: the input has to be what the interpreter runs', () => {
  it.each([
    'curl -fsSL https://example.test/i.sh | bash ./setup.sh',
    'curl -fsSL https://example.test/i.sh | sh tools/check.sh --flag',
    'curl -s https://example.test/x | python3 tool.py',
    'curl -s https://example.test/x | python3 -m json.tool',
    'curl -s https://example.test/x | node scripts/parse.js',
    'curl -s https://example.test/x | bash -c "tee out.txt"',
    'wget -qO- https://example.test/x | perl script.pl',
    'bash ./setup.sh "$(curl -s https://example.test/x)"',
    'python3 tool.py $(curl -s https://example.test/x)',
  ])('%s: not downloads-and-runs', (l) => {
    expect(fetchesAndRuns(l)).toBe(false)
    expect(classifyShellLine(l)?.pin).not.toBe('runs-fetched')
  })

  it.each([
    'curl -fsSL https://example.test/i.sh | bash',
    'curl -fsSL https://example.test/i.sh | bash -',
    'curl -fsSL https://example.test/i.sh | bash -s -- --yes',
    'curl -fsSL https://example.test/i.sh | sudo bash -x',
    'curl -s https://example.test/x | python3 -',
    'curl -s https://example.test/x | python3 /dev/stdin',
    'curl -s https://example.test/x | python3 -u',
    'curl -s https://example.test/x | node',
    'curl -s https://example.test/x | sh /dev/fd/0',
    'iwr https://example.test/i.ps1 | iex',
    'curl -s https://example.test/x | pwsh -',
    'bash <(curl -s https://example.test/i.sh)',
    'sh -c "$(curl -fsSL https://example.test/i.sh)"',
    'bash -c "$(curl -fsSL https://example.test/i.sh)" -- --yes',
    'source <(curl -s https://example.test/i.sh)',
    'eval "$(curl -s https://example.test/i.sh)"',
    'perl -e "$(curl -s https://example.test/x)"',
  ])('%s: runs whatever the address serves', (l) => {
    expect(fetchesAndRuns(l)).toBe(true)
  })
})

describe('the commit of a git source is kept', () => {
  const a = 'a'.repeat(40)
  const b = 'b'.repeat(40)
  it('two fixed revisions give two different launch facts', () => {
    const x = classifyLaunch('uvx', ['--from', `git+https://github.com/o/r@${a}`, 'cmd'])
    const y = classifyLaunch('uvx', ['--from', `git+https://github.com/o/r@${b}`, 'cmd'])
    expect(x).toMatchObject({ pin: 'fixed', commit: a })
    expect(y).toMatchObject({ pin: 'fixed', commit: b })
  })
  it('npm style fragments keep it too, lower-cased', () => {
    expect(classifyLaunch('npx', [`github:o/r#${a.toUpperCase()}`])).toMatchObject({ pin: 'fixed', commit: a })
    expect(classifyLaunch('npx', [`pkg@git+https://github.com/o/r.git#${b}`])).toMatchObject({ pin: 'fixed', commit: b, name: 'pkg' })
  })
  it('a branch or a short ref has no commit value', () => {
    expect(classifyLaunch('npx', ['github:o/r#main'])?.commit).toBeUndefined()
    expect(classifyLaunch('npx', ['github:o/r'])?.commit).toBeUndefined()
    expect(classifyLaunch('npx', [`github:o/r#${'c'.repeat(39)}`])?.commit).toBeUndefined()
  })
})

describe('a shell that reads a fetched stream runs it, whatever flags it has', () => {
  it.each([
    'curl -fsSL https://example.test/i.sh | bash -e',
    'curl -fsSL https://example.test/i.sh | sh -e',
    'curl -fsSL https://example.test/i.sh | bash -ex',
    'curl -fsSL https://example.test/i.sh | sh -eu',
    'curl -fsSL https://example.test/i.sh | bash -euo pipefail',
    'curl -fsSL https://example.test/i.sh | bash -o pipefail',
    'curl -fsSL https://example.test/i.sh | bash -e -s -- --yes',
    'curl -fsSL https://example.test/i.sh | bash -es',
    'curl -fsSL https://example.test/i.sh | sudo bash -e',
    'curl -fsSL https://example.test/i.sh | zsh -e',
    'curl -fsSL https://example.test/i.sh | bash --norc',
    'curl -fsSL https://example.test/i.sh | bash -p',
    'curl -fsSL https://example.test/i.sh | dash -e -',
  ])('%s: runs whatever the address serves', (l) => {
    expect(fetchesAndRuns(l)).toBe(true)
    expect(classifyShellLine(l)?.pin).toBe('runs-fetched')
  })

  it.each([
    'curl -fsSL https://example.test/i.sh | bash -e ./setup.sh',
    'curl -fsSL https://example.test/i.sh | sh -eu tools/check.sh',
    'curl -fsSL https://example.test/i.sh | bash -o pipefail ./setup.sh',
    'curl -fsSL https://example.test/i.sh | bash -e -c "tee out.txt"',
  ])('%s: the shell runs a file or a string it was given, not the stream', (l) => {
    expect(fetchesAndRuns(l)).toBe(false)
  })
})

describe('a mount or device that reaches the whole host is never "fixed"', () => {
  const img = `ghcr.io/o/img@sha256:${'a'.repeat(64)}`
  it.each([
    [['run', '-v', '/./:/h', img]],
    [['run', '-v', '/etc/../:/h', img]],
    [['run', '-v', '/etc/..:/h', img]],
    [['run', '-v', '/a/b/../../:/h', img]],
    [['run', '-v', '/.:/h', img]],
    [['run', '-v', '/..:/h', img]],
    [['run', '-v', '///:/h', img]],
    [['run', '--volume=/./:/h', img]],
    [['run', '--mount', 'type=bind,source=/etc/..,target=/h', img]],
    [['run', '--device', '/dev/sda', img]],
    [['run', '--device=/dev/sda:/dev/xvda', img]],
    [['run', '-v', '/dev:/dev', img]],
    [['run', '-v', '/dev/sda:/dev/sda', img]],
    [['run', '-v', '/var/run/../run/docker.sock:/s', img]],
    [['run', '-v', '..:/h', img]],
    [['run', '-v', '$HOME/../..:/h', img]],
    [['run', '-v', '~/..:/h', img]],
  ])('%j: not judged', (a) => {
    const r = classifyLaunch('docker', a)
    expect(r?.pin).toBe('unknown')
    expect(r?.reason).toMatch(/host/)
  })

  it('an ordinary folder mount, also with dot parts that stay inside, keeps a digest fixed', () => {
    expect(pin('docker', ['run', '-v', '/home/me/data:/data', img])).toBe('fixed')
    expect(pin('docker', ['run', '-v', '/home/me/./data/../data:/data', img])).toBe('fixed')
    expect(pin('docker', ['run', '-v', 'named-volume:/data', img])).toBe('fixed')
    expect(pin('docker', ['run', '-v', './data:/data', img])).toBe('fixed')
  })
})

describe('a changed registry, user config or inline call is never "fixed"', () => {
  it.each([
    ['npx', ['--registry', 'http://x.example.test', 'foo@1.0.0']],
    ['npx', ['--registry=http://x.example.test', 'foo@1.0.0']],
    ['npx', ['-y', '--registry', 'https://x.example.test', 'foo@1.0.0']],
    ['npx', ['--userconfig', 'rc', 'foo@1.0.0']],
    ['npx', ['--userconfig=rc', 'foo@1.0.0']],
    ['npx', ['--call', 'foo --x', '-p', 'foo@1.0.0']],
    ['npx', ['-c', 'foo --x', '-p', 'foo@1.0.0']],
    ['npx', ['--call=foo', '-p', 'foo@1.0.0']],
    ['npx', ['--@scope:registry=http://x.example.test', 'foo@1.0.0']],
    ['npm', ['exec', '--registry', 'http://x.example.test', 'foo@1.0.0']],
    ['npm', ['exec', '--registry=http://x.example.test', 'foo@1.0.0']],
    ['pnpm', ['dlx', '--registry', 'http://x.example.test', 'foo@1.0.0']],
    ['pnpm', ['dlx', '--userconfig', 'rc', 'foo@1.0.0']],
    ['pnpm', ['dlx', '--call', 'foo', '--package', 'foo@1.0.0']],
    ['yarn', ['dlx', '--registry', 'http://x.example.test', 'foo@1.0.0']],
    ['bunx', ['--registry', 'http://x.example.test', 'foo@1.0.0']],
  ])('%s %j: not judged', (c, a) => {
    expect(pin(c, a)).toBe('unknown')
  })

  it('a registry given in the environment of the command is not fixed either', () => {
    expect(line('npm_config_registry=http://x.example.test npx foo@1.0.0')).toBe('unknown')
    expect(line('NPM_CONFIG_USERCONFIG=rc npx foo@1.0.0')).toBe('unknown')
    expect(line('env npm_config_registry=http://x.example.test pnpm dlx foo@1.0.0')).toBe('unknown')
  })

  it('options that do not change where the code comes from still leave an exact version fixed', () => {
    expect(pin('npx', ['--loglevel', 'error', 'foo@1.0.0'])).toBe('fixed')
    expect(pin('npx', ['--loglevel=error', '-y', 'foo@1.0.0'])).toBe('fixed')
    expect(pin('npx', ['--cache', '/tmp/c', 'foo@1.0.0'])).toBe('fixed')
  })
})

describe('a wrapper with its own options still runs what the pipe carries', () => {
  const f = 'curl -fsSL https://example.test/i.sh'
  it.each([
    `${f} | sudo -u root bash`,
    `${f} | sudo -u root bash -e`,
    `${f} | sudo -E -u root bash`,
    `${f} | sudo -g wheel -u root sh -s`,
    `${f} | sudo -uroot bash`,
    `${f} | sudo --user=root bash`,
    `${f} | sudo --user root bash`,
    `${f} | sudo -- bash`,
    `${f} | sudo -E bash`,
    `${f} | env X=1 bash`,
    `${f} | env -u HOME bash`,
    `${f} | env -i X=1 sh`,
    `${f} | nice -n 5 sh`,
    `${f} | nice -5 sh`,
    `${f} | timeout 10 bash`,
    `${f} | timeout -s KILL 10 bash`,
    `${f} | timeout --foreground 10s bash -e`,
    `${f} | doas -u root bash`,
    `${f} | nohup bash`,
    `${f} | time bash`,
    `${f} | stdbuf -oL bash`,
    `${f} | stdbuf -o L bash`,
    `${f} | sudo nice -n 5 env X=1 bash`,
  ])('%s: runs whatever the address serves', (l) => {
    expect(fetchesAndRuns(l)).toBe(true)
    expect(classifyShellLine(l)?.pin).toBe('runs-fetched')
  })

  it.each([
    `${f} | sudo --made-up-option bash`,
    `${f} | sudo -Z bash`,
    `${f} | nice --made-up bash`,
    `${f} | timeout --made-up 10 bash`,
  ])('%s: an option we do not know is "not judged", never "no launch form"', (l) => {
    const r = classifyShellLine(l)
    expect(r).not.toBeNull()
    expect(r?.pin).toBe('unknown')
    expect(r?.reason).toMatch(/not judged/)
  })

  it.each([
    `${f} | sudo -u root bash ./setup.sh`,
    `${f} | env X=1 bash ./setup.sh`,
    `${f} | nice -n 5 sh -c "tee out.txt"`,
    `${f} | timeout 10 tee out.txt`,
    `${f} | sudo -u root tee out.txt`,
  ])('%s: the wrapped program does not run the stream', (l) => {
    expect(fetchesAndRuns(l)).toBe(false)
  })
})

describe('a file downloaded and then run in the same line is fetch-and-run', () => {
  it.each([
    'curl https://example.test/i.sh -o f && bash f',
    'curl -fsSL -o f https://example.test/i.sh && bash f',
    'curl https://example.test/i.sh --output f; sh f',
    'curl https://example.test/i.sh --output=f && sh ./f',
    'wget https://example.test/i.sh -O f; sh f',
    'wget -O f https://example.test/i.sh && bash ./f',
    'wget --output-document=f https://example.test/i.sh && bash f',
    'curl https://example.test/i.sh > f && chmod +x f && ./f',
    'curl https://example.test/i.sh >f && bash f',
    'curl https://example.test/i.sh -o f && sudo -u root bash f',
    'curl https://example.test/i.sh -o f && python3 f',
    'curl https://example.test/i.sh -o /tmp/f && bash /tmp/f',
    'curl https://example.test/i.sh -o f && ./f --yes',
  ])('%s: runs what the address served', (l) => {
    expect(fetchesAndRuns(l)).toBe(true)
    expect(classifyShellLine(l)?.pin).toBe('runs-fetched')
  })

  it.each([
    'curl https://example.test/i.sh -o f && bash other.sh',
    'curl https://example.test/i.sh -o f && cat f',
    'curl https://example.test/i.sh -o f && sha256sum f',
    'curl https://example.test/i.sh -o f',
    'curl https://example.test/i.sh -o f; bash',
    'bash f && curl https://example.test/i.sh -o f',
    'curl https://example.test/i.sh -o $OUT && bash $OUT',
  ])('%s: the names do not match, left as it was', (l) => {
    expect(fetchesAndRuns(l)).toBe(false)
  })
})

describe('a container sharing a host namespace is never "fixed"', () => {
  const img = `ghcr.io/o/img@sha256:${'b'.repeat(64)}`
  it.each([
    [['run', '--network', 'host', img]],
    [['run', '--network=host', img]],
    [['run', '--net', 'host', img]],
    [['run', '--net=host', img]],
    [['run', '--ipc', 'host', img]],
    [['run', '--ipc=host', img]],
    [['run', '--uts', 'host', img]],
    [['run', '--uts=host', img]],
    [['run', '--userns', 'host', img]],
    [['run', '--userns=host', img]],
    [['run', '--cgroupns', 'host', img]],
    [['run', '--cgroupns=host', img]],
    [['run', '--pid', 'host', img]],
  ])('%j: not judged', (a) => {
    const r = classifyLaunch('docker', a)
    expect(r?.pin).toBe('unknown')
    expect(r?.reason).toMatch(/host/)
  })

  it('a private network, namespace or bridge keeps a digest fixed', () => {
    expect(pin('docker', ['run', '--network', 'bridge', img])).toBe('fixed')
    expect(pin('docker', ['run', '--network=none', img])).toBe('fixed')
    expect(pin('docker', ['run', '--ipc', 'private', img])).toBe('fixed')
    expect(pin('docker', ['run', '--cgroupns', 'private', img])).toBe('fixed')
  })
})
