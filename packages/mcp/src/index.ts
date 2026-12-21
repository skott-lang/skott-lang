/** MCP package surface: stdio server (E03-S07) plus the pure read-tier tools module (E03-S06). */
export const PACKAGE_NAME = "@skott-lang/mcp" as const;

export {
  auditProof,
  collectBuildFiles,
  collectSourceFiles,
  explainSyntax,
  extractFunctions,
  findBazelProvedFalse,
  lookupContract,
  lookupLemma,
  maskCommentsAndStrings,
  maskStarlarkCommentsAndStrings,
  parseGrammarCoverage,
  pendingProofs,
  readSkottTomlTrusted,
  type GrammarRow,
  type LemmaSearcher,
  type ReadToolsContext,
  type SourceFunction,
} from "./read-tools.ts";
export type {
  AuditProofOutput,
  ErrorObject,
  ExplainSyntaxOutput,
  LookupContractOutput,
  LookupLemmaOutput,
  PendingProofsOutput,
} from "./read-tools.ts";
export {
  McpToolError,
  TOOL_TIERS,
  createSkottMcpServer,
  type ShippedToolName,
  mcpToolError,
  redirectConsoleToStderr,
  runSkottMcpStdio,
  type BuildRunner,
  type CheckRunner,
  type GetJobRunner,
  type McpServerInfo,
  type SkottMcpDeps,
} from "./server.ts";
