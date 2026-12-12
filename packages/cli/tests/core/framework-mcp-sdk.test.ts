/** MCP SDK server detection: the CLI names the stack from package.json; the name is not requested until rules for it are proven. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupTrees, mkTree } from '../helpers/cli-fixture.js'
import { detectFrameworks } from '../../src/core/framework.js'
import { stackDisplayName } from '../../src/core/fix-guidance.js'
import { requestedStacks } from '../../src/core/stack-request.js'

afterEach(cleanupTrees)
const names = (files: Record<string, string>): string[] => detectFrameworks(mkTree(files)).frameworks.map((f) => f.name)
const pkg = (o: Record<string, unknown>): string => JSON.stringify(o)

describe('MCP SDK detection', () => {
  it('the official TypeScript SDK in dependencies or devDependencies names mcp-sdk, with its version', () => {
    const a = detectFrameworks(mkTree({ 'package.json': pkg({ dependencies: { '@modelcontextprotocol/sdk': '^1.12.0' } }) })).frameworks
    expect(a).toEqual([{ name: 'mcp-sdk', version: '1.12.0' }])
    expect(names({ 'package.json': pkg({ devDependencies: { '@modelcontextprotocol/sdk': '1.0.0' } }) })).toEqual(['mcp-sdk'])
  })
  it('the split server package of the newer SDK names it too', () => {
    expect(names({ 'package.json': pkg({ dependencies: { '@modelcontextprotocol/server': '2.0.0' } }) })).toEqual(['mcp-sdk'])
  })
  it('workspace packages are read', () => {
    expect(names({
      'package.json': pkg({ workspaces: ['packages/*'] }),
      'packages/srv/package.json': pkg({ dependencies: { '@modelcontextprotocol/sdk': '1.0.0' } }),
    })).toEqual(['mcp-sdk'])
  })
  it('look-alikes and other packages name nothing', () => {
    expect(names({ 'package.json': pkg({ dependencies: { 'modelcontextprotocol': '1', '@modelcontextprotocol/inspector': '1', 'mcp-sdk': '1', '@acme/modelcontextprotocol-sdk': '1' } }) })).toEqual(['generic'])
    expect(names({ 'package.json': pkg({ dependencies: {} }), '.mcp.json': '{"mcpServers":{}}' })).toEqual(['generic'])
  })
  it('does not move the primary stack of a repo that already has one', () => {
    expect(names({ 'package.json': pkg({ dependencies: { next: '15.0.0', '@modelcontextprotocol/sdk': '1.0.0' } }) })).toEqual(['nextjs', 'mcp-sdk'])
  })
  it('it has a display name and is not requested yet', () => {
    expect(stackDisplayName('mcp-sdk')).toBe('MCP SDK')
    expect(requestedStacks(['mcp-sdk'])).toEqual(['generic'])
    expect(requestedStacks(['nextjs', 'mcp-sdk'])).toEqual(['nextjs'])
  })
})
