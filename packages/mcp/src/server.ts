import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  InitializeRequestSchema,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/sdk/types.js";
import { getJob, SandboxRefusal, validate, type GateSeams } from "@skott-lang/policy-sandbox";
import {
  AuditProofInputSchema,
  AuditProofOutputSchema,
  BuildInputSchema,
  BuildOutputSchema,
  CheckInputSchema,
  CheckOutputSchema,
  ErrorObjectSchema,
  ExplainSyntaxInputSchema,
  ExplainSyntaxOutputSchema,
  GetJobInputSchema,
  JobViewSchema,
  LookupContractInputSchema,
  LookupContractOutputSchema,
  LookupLemmaInputSchema,
  LookupLemmaOutputSchema,
  PendingProofsInputSchema,
  PendingProofsOutputSchema,
  TOOL_DESCRIPTIONS,
  type BuildOutput,
  type CheckInput,
  type CheckOutput,
  type ErrorObject,
  type PolicyTier,
} from "@skott-lang/protocol";
import {
  auditProof,
  explainSyntax,
  lookupContract,
  lookupLemma,
  pendingProofs,
  type LemmaSearcher,
  type ReadToolsContext,
} from "./read-tools.ts";

/**
 * `skott mcp` stdio server (E03-S07). Composition root: the CLI
 * registering the `mcp` subcommand injects the real check/build
 * runners (coreCheck/coreBuild over prepareSources); tests inject
 * doubles. This module never spawns a compiler itself — every spawn
 * stays behind policy-sandbox via the injected runner / getJob.
 */

export interface McpServerInfo {
  skottVersion: string;
  schemaVersion: 1;
  compilerRev: string;
  edition: string;
}

export type CheckRunner = (args: {
  paths: readonly string[] | undefined;
  mode: "unproved" | "proved" | "both";
  wait: boolean;
  projectRoot: string;
}) => Promise<CheckOutput>;
export type BuildRunner = (args: {
  paths: readonly string[] | undefined;
  mode: "unproved" | "proved" | "both";
  wait: boolean;
  projectRoot: string;
}) => Promise<BuildOutput>;
/**
 * `skott_get_job` backend (E03-S08): the local server reads the
 * local jobs root; the remote proxy (`skott mcp --remote`) injects
 * a backend that tails the remote job over ssh instead. Throwing
 * `RangeError("job not found: …")` maps to JOB_NOT_FOUND (AC2).
 */
export type GetJobRunner = (input: {
  jobId: string;
  sinceSeq?: number;
  severity?: "info" | "error" | "warning" | "note";
  limit?: number;
}) => Promise<import("@skott-lang/protocol").JobView> | import("@skott-lang/protocol").JobView;

export interface SkottMcpDeps {
  projectRoot: string;
  info: McpServerInfo;
  /** Standard MCP server capabilities; defaults to `{tools:{listChanged:true}}` via the SDK. */
  capabilities?: Record<string, unknown>;
  check?: CheckRunner;
  build?: BuildRunner;
  /** Remote `skott_get_job` backend; defaults to the local jobs root. */
  getJob?: GetJobRunner;
  lemmaSearcher?: LemmaSearcher;
  /** Jobs root override (default `<projectRoot>/.skott/jobs`). */
  jobsRoot?: string;
  /** Gate seams for policy `validate()` (audit writer / hostname). */
  gateSeams?: GateSeams;
  /** Read-tools context overrides (grammar table injection for installed builds). */
  readTools?: Partial<ReadToolsContext>;
}

/** A domain error that must ride the wire as an ErrorObject (AC2), never a thrown protocol error. */
export class McpToolError extends Error {
  readonly errorObject: ErrorObject;
  constructor(errorObject: ErrorObject) {
    super(errorObject.message);
    this.name = "McpToolError";
    this.errorObject = ErrorObjectSchema.parse(errorObject);
  }
}

export function mcpToolError(
  code: string,
  message: string,
  retryable: boolean,
  tier?: PolicyTier,
): McpToolError {
  return new McpToolError(
    tier !== undefined ? { code, message, retryable, tier } : { code, message, retryable },
  );
}

type ToolResult =
  | {
      structuredContent: Record<string, unknown>;
      content: { type: "text"; text: string }[];
      isError?: boolean;
    }
  | { structuredContent: Record<string, unknown>; content: { type: "text"; text: string }[] };

function okResult(output: unknown): ToolResult {
  const obj = output as Record<string, unknown>;
  return { structuredContent: obj, content: [{ type: "text", text: JSON.stringify(obj) }] };
}

function errorResult(errorObject: ErrorObject): ToolResult {
  // Errors carry NO structuredContent: the SDK client validates
  // structuredContent against the registered success outputSchema
  // even on isError results, and a union output schema breaks the
  // SDK server-side validator. The ErrorObject rides as compact
  // JSON text with isError:true (AC2).
  const obj = ErrorObjectSchema.parse(errorObject);
  return {
    content: [{ type: "text", text: JSON.stringify(obj) }],
    isError: true,
  } as ToolResult;
}

function refusalError(error: SandboxRefusal, tier: PolicyTier): ErrorObject {
  if (error.exitCode === 4) {
    return { code: "POLICY_DENIED", message: error.message, retryable: false, tier };
  }
  if (error.exitCode === 3) {
    return { code: "ENV_MISSING", message: error.message, retryable: true, tier };
  }
  return { code: "INVALID_INPUT", message: error.message, retryable: false, tier };
}

interface ToolSpec {
  name: keyof typeof TOOL_DESCRIPTIONS;
  tier: PolicyTier;
  run: (input: never) => Promise<unknown> | unknown;
}

/**
 * Policy tier per shipped tool (E06-S08): the single source the site
 * tool list (`scripts/gen-tools.ts`) reads, so the docs page derives
 * tiers from the server instead of a second hand-written list.
 * `skott_translate` is schema-frozen but unshipped until E08 and has
 * no entry here.
 */
export const TOOL_TIERS = {
  skott_check: "code-execution",
  skott_build: "code-execution",
  skott_get_job: "read",
  skott_lookup_lemma: "read",
  skott_lookup_contract: "read",
  skott_pending_proofs: "read",
  skott_audit_proof: "read",
  skott_explain_syntax: "read",
} as const satisfies Readonly<Record<string, PolicyTier>>;
export type ShippedToolName = keyof typeof TOOL_TIERS;

/**
 * Build the McpServer with all 8 shipped tools (skott_translate is
 * schema-frozen but unlisted until E08). Every handler is wrapped:
 * domain failures become ErrorObject results with `isError:true`
 * (AC2); unexpected failures are logged with a `[tool]` tag and
 * returned as a generic INTERNAL_ERROR — internals never leak.
 */
export function createSkottMcpServer(deps: SkottMcpDeps): McpServer {
  const readCtx: ReadToolsContext = {
    projectRoot: deps.projectRoot,
    ...(deps.jobsRoot !== undefined ? { jobsRoot: deps.jobsRoot } : {}),
    ...(deps.readTools ?? {}),
  };
  const jobsRoot = deps.jobsRoot ?? join(deps.projectRoot, ".skott", "jobs");
  const server = new McpServer(
    {
      name: "skott",
      version: deps.info.skottVersion,
      // Extra handshake fields ride serverInfo on the wire (AC1); the
      // SDK client schema strips unknown serverInfo keys, so the
      // initialize handler below also returns them at top level.
      ...deps.info,
    } as never,
    {
      capabilities: {
        tools: { listChanged: true },
        ...(deps.capabilities ?? {}),
      } as never,
    },
  );

  // AC1 handshake: override initialize to add the frozen fields at
  // top level of the result (ResultSchema is loose, so they survive
  // parsing on both ends). Mirrors the SDK _oninitialize negotiation.
  server.server.setRequestHandler(InitializeRequestSchema, async (request) => {
    const requested = request.params.protocolVersion;
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested as never)
      ? requested
      : LATEST_PROTOCOL_VERSION;
    return {
      protocolVersion,
      capabilities: { tools: { listChanged: true }, ...(deps.capabilities ?? {}) },
      serverInfo: { name: "skott", version: deps.info.skottVersion, ...deps.info },
      skottVersion: deps.info.skottVersion,
      schemaVersion: deps.info.schemaVersion,
      compilerRev: deps.info.compilerRev,
      edition: deps.info.edition,
    } as never;
  });

  const wrap = (spec: ToolSpec) => {
    return async (input: never) => {
      try {
        const output = await spec.run(input);
        if (
          output !== null &&
          typeof output === "object" &&
          "code" in output &&
          "message" in output &&
          "retryable" in output
        ) {
          return errorResult(output as ErrorObject);
        }
        return okResult(output);
      } catch (error) {
        if (error instanceof McpToolError) return errorResult(error.errorObject);
        if (error instanceof SandboxRefusal) return errorResult(refusalError(error, spec.tier));
        console.error(`[${spec.name}] tool failed`, error);
        return errorResult({
          code: "INTERNAL_ERROR",
          message: "tool failed unexpectedly; see server stderr log",
          retryable: true,
          tier: spec.tier,
        });
      }
    };
  };

  const policyGate = (command: string, tier: PolicyTier, paths?: readonly string[]): void => {
    const decision = validate(
      {
        command,
        actor: "mcp",
        projectRoot: deps.projectRoot,
        ...(paths !== undefined ? { paths: [...paths] } : {}),
      },
      deps.gateSeams,
    );
    if (decision.allow) return;
    if (decision.exit === 4) {
      throw mcpToolError("POLICY_DENIED", decision.reason ?? "policy refused", false, tier);
    }
    throw mcpToolError(
      "ENV_MISSING",
      decision.reason ?? "policy decision could not be completed",
      true,
      tier,
    );
  };

  const missingRunner = (tool: string): McpToolError =>
    mcpToolError(
      "ENV_MISSING",
      `${tool} runner is not configured on this server`,
      true,
      "code-execution",
    );

  const specs: ToolSpec[] = [
    {
      name: "skott_check",
      tier: TOOL_TIERS.skott_check,
      run: async (input: CheckInput) => {
        policyGate("check", "code-execution", input.paths);
        if (deps.check === undefined) throw missingRunner("skott_check");
        const out = await deps.check({
          paths: input.paths,
          mode: input.mode ?? "both",
          wait: input.wait ?? true,
          projectRoot: deps.projectRoot,
        });
        return CheckOutputSchema.parse(out);
      },
    },
    {
      name: "skott_build",
      tier: TOOL_TIERS.skott_build,
      run: async (input: CheckInput) => {
        policyGate("build", "code-execution", input.paths);
        if (deps.build === undefined) throw missingRunner("skott_build");
        const out = await deps.build({
          paths: input.paths,
          mode: input.mode ?? "both",
          wait: input.wait ?? true,
          projectRoot: deps.projectRoot,
        });
        return BuildOutputSchema.parse(out);
      },
    },
    {
      name: "skott_get_job",
      tier: TOOL_TIERS.skott_get_job,
      run: async (input: {
        jobId: string;
        sinceSeq?: number;
        severity?: "info" | "error" | "warning" | "note";
        limit?: number;
      }) => {
        try {
          const view =
            deps.getJob !== undefined
              ? await deps.getJob(input)
              : getJob(input.jobId, {
                  jobsRoot,
                  projectRoot: deps.projectRoot,
                  ...(input.sinceSeq !== undefined ? { sinceSeq: input.sinceSeq } : {}),
                  ...(input.severity !== undefined ? { severity: input.severity } : {}),
                  ...(input.limit !== undefined ? { limit: input.limit } : {}),
                });
          return JobViewSchema.parse(view);
        } catch (error) {
          if (error instanceof RangeError && /job not found/.test(error.message)) {
            throw mcpToolError("JOB_NOT_FOUND", `job not found: ${input.jobId}`, false, "read");
          }
          throw error;
        }
      },
    },
    {
      name: "skott_lookup_lemma",
      tier: TOOL_TIERS.skott_lookup_lemma,
      run: (input: unknown) => {
        if (deps.lemmaSearcher === undefined) {
          throw mcpToolError(
            "LEMMA_INDEX_UNAVAILABLE",
            "AnTT lemma index is not available on this host (compiler tree not configured)",
            true,
            "read",
          );
        }
        return LookupLemmaOutputSchema.parse(lookupLemma(input, deps.lemmaSearcher));
      },
    },
    {
      name: "skott_lookup_contract",
      tier: TOOL_TIERS.skott_lookup_contract,
      run: (input: unknown) => LookupContractOutputSchema.parse(lookupContract(input, readCtx)),
    },
    {
      name: "skott_pending_proofs",
      tier: TOOL_TIERS.skott_pending_proofs,
      run: (input: { paths?: string[] }) => {
        policyGate("pending", "read", input.paths);
        return PendingProofsOutputSchema.parse(pendingProofs(input, readCtx));
      },
    },
    {
      name: "skott_audit_proof",
      tier: TOOL_TIERS.skott_audit_proof,
      run: (input: { paths?: string[]; baseline?: string }) => {
        policyGate("audit", "read", input.paths);
        return AuditProofOutputSchema.parse(auditProof(input, readCtx));
      },
    },
    {
      name: "skott_explain_syntax",
      tier: TOOL_TIERS.skott_explain_syntax,
      run: (input: unknown) => {
        const out = explainSyntax(input, readCtx);
        if ("code" in out && "retryable" in out) return out;
        return ExplainSyntaxOutputSchema.parse(out);
      },
    },
  ];

  const schemas: Record<string, { input: never; output?: never }> = {
    skott_check: { input: CheckInputSchema as never, output: CheckOutputSchema as never },
    skott_build: { input: BuildInputSchema as never, output: BuildOutputSchema as never },
    skott_get_job: { input: GetJobInputSchema as never, output: JobViewSchema as never },
    skott_lookup_lemma: {
      input: LookupLemmaInputSchema as never,
      output: LookupLemmaOutputSchema as never,
    },
    skott_lookup_contract: {
      input: LookupContractInputSchema as never,
      output: LookupContractOutputSchema as never,
    },
    skott_pending_proofs: {
      input: PendingProofsInputSchema as never,
      output: PendingProofsOutputSchema as never,
    },
    skott_audit_proof: {
      input: AuditProofInputSchema as never,
      output: AuditProofOutputSchema as never,
    },
    skott_explain_syntax: {
      input: ExplainSyntaxInputSchema as never,
      output: ExplainSyntaxOutputSchema as never,
    },
  };

  for (const spec of specs) {
    const s = schemas[spec.name];
    server.registerTool(
      spec.name,
      {
        description: TOOL_DESCRIPTIONS[spec.name],
        inputSchema: s?.input as never,
        outputSchema: s?.output as never,
      },
      wrap(spec) as never,
    );
  }
  return server;
}

/**
 * AC6: stdout carries ONLY protocol frames. Redirect every
 * `console.*` channel to stderr BEFORE the server starts (the SDK
 * transport writes frames to stdout directly), so library logging
 * can never corrupt the frame stream.
 */
export function redirectConsoleToStderr(): void {
  const toStderr = (...args: unknown[]): void => {
    process.stderr.write(`${args.map((a) => (typeof a === "string" ? a : String(a))).join(" ")}\n`);
  };
  // console.error/console.warn already go to stderr; log/info/debug do not.
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
}

/** Run the server over stdio until stdin closes (EOF). Logs go to stderr (AC6). */
export async function runSkottMcpStdio(deps: SkottMcpDeps): Promise<number> {
  redirectConsoleToStderr();
  const server = createSkottMcpServer(deps);
  const transport = new StdioServerTransport();
  try {
    await server.connect(transport);
    await new Promise<void>((resolve) => {
      const done = (): void => resolve();
      process.stdin.once("end", done);
      process.stdin.once("close", done);
    });
    return 0;
  } catch (error) {
    console.error("[skott_mcp] stdio server failed", error);
    return 3;
  } finally {
    try {
      await server.close();
    } catch (error) {
      console.error("[skott_mcp] server close failed", error);
    }
  }
}
