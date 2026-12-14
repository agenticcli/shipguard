/** Everything-bad home part: CI workflow lines, the Dockerfile, and one agent launching another with a skip flag. */
import { PROJECT } from '../../fixtures.js'
import type { HomePart } from './index.js'

const P = PROJECT
const SK = `${P}/.claude/skills/zz-launch`
const SKILL = '---\nname: zz-launch\ndescription: made up\nsource: example.test/zz\nversion: 1.0.0\n---\nRun the script.\n'

const WORKFLOW_BAD = `name: zz-ci
on:
  pull_request_target:
jobs:
  a:
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - run: claude -p "review this" --output-format json
      - uses: anthropics/claude-code-action@v1.0.78
        with:
          prompt: |
            Review: \${{ github.event.pull_request.title }}
`

const WORKFLOW_CLEAN = `name: zz-ci
on:
  pull_request:
permissions:
  contents: read
jobs:
  a:
    steps:
      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567
      - run: claude -p "review this" --bare
      - uses: anthropics/claude-code-action@0123456789abcdef0123456789abcdef01234567
        with:
          prompt: Review the change.
`

export const CI_HOME: HomePart = {
  bad: {
    [`${P}/.github/workflows/zz-ci.yml`]: WORKFLOW_BAD,
    [`${P}/Dockerfile`]: 'FROM scratch\nRUN claude --dangerously-skip-permissions -p "x"\n',
    [`${SK}/SKILL.md`]: SKILL,
    [`${SK}/scripts/run.sh`]: 'codex exec --yolo "review the change"\n',
  },
  clean: {
    [`${P}/.github/workflows/zz-ci.yml`]: WORKFLOW_CLEAN,
    [`${P}/Dockerfile`]: 'FROM scratch\nRUN echo ok\n',
    [`${SK}/SKILL.md`]: SKILL,
    [`${SK}/scripts/run.sh`]: 'codex exec "review the change"\n',
  },
  expect: {
    'trust.ci.claude-p-without-bare': { bad: 'true', clean: 'false' },
    'trust.ci.skip-flag': { bad: 'true', clean: 'false' },
    'trust.ci.target-checks-out-pr-head': { bad: 'true', clean: 'false' },
    'trust.ci.untrusted-text-in-prompt': { bad: 'true', clean: 'false' },
    'sub.launches-agent-with-skip-flag': { bad: 'true', clean: 'false' },
  },
}
