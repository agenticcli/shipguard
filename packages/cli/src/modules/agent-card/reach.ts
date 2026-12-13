/**
 * agent-card/reach.ts: the one place other code imports the agent reach resolvers from.
 *
 * Types and helpers shared by every per-agent resolver, plus the Claude Code resolver. A resolver for another
 * agent implements `Resolver` (axes.ts), reads files only through `ReachReader`, and returns an
 * `AgentReachEntry` that fits packages/cli/schema/agent-reach.json. Nothing here prints or starts a command.
 */
export * from './axes.js'
export { fsReader } from './reader.js'
export { CUT_POINTS, atLeast, compareVersion, parseVersion, versionFromInstallLink } from './version.js'
export { claudeStartMode } from './mode.js'
export type { ClaudeLayer, ClaudeLayerName, ClaudeLayers, ModeCase, StartModeResult } from './mode.js'
export { classifyRule, parseRule, ruleReach } from './run-anything.js'
export type { AxisReach, ParsedRule, RuleClass, RuleClassification } from './run-anything.js'
export { claudeResolver, readClaudeLayers, resolveClaude } from './resolve-claude.js'
export type { AlternativeAxes, ClaudeFacts, ClaudeInput, RuleFact } from './resolve-claude.js'
export { codexResolver, codexVersion, readCodexLayers, resolveCodex } from './resolve-codex.js'
export type { CodexFacts } from './resolve-codex.js'
export { findDoors, readProjectAdds } from './doors.js'
export type { Door, DoorEdge, DoorId, DoorsInput, DoorsResult, ProjectAdds, ProjectAddsEntry, ProjectAddsFacts } from './doors.js'
export { CONTROL_FILES, configFilesOf, controlFilesOf, protectionListCovers, writerProtects } from './control-files.js'
export type { AgentId, ControlFile, ControlRole } from './control-files.js'
