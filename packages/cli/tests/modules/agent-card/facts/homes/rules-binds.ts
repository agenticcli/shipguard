/** Everything-bad home part: a saved Codex command rule that allows a broad program, and a local tool server open on every interface. */
import { HOME, J, PROJECT } from '../../fixtures.js'
import type { HomePart } from './index.js'

export const RULES_BINDS_HOME: HomePart = {
  bad: {
    [`${HOME}/.codex/rules/default.rules`]: 'prefix_rule(pattern = ["git"], decision = "allow")\n',
    // Same name as a server the tool-server part already plants, so its server count stays as it is.
    [`${PROJECT}/.mcp.json`]: J({ mcpServers: { 'zz-shadow': { args: ['--host', '0.0.0.0', '--port', '9000'] } } }),
  },
  clean: {
    [`${HOME}/.codex/rules/default.rules`]: 'prefix_rule(pattern = ["git", "status"], decision = "allow")\nprefix_rule(pattern = ["rm"], decision = "forbidden")\n',
  },
  expect: {
    'perm.codex-rule.broad-allow': { bad: 'true', clean: 'false' },
    'mcp.launch.bind-all-interfaces': { bad: 'true', clean: 'false' },
  },
}
