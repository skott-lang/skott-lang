/**
 * Generate the site MCP tool list from the real server (E06-S08 AC1/AC5).
 *
 * Boots `createSkottMcpServer` from `packages/mcp` over an in-memory
 * transport, calls `tools/list` the way an MCP client does, and writes
 * `site/src/data/generated/tools.json` (name, purpose/description,
 * input schema, output schema, tier) with a `sourceHash` header over
 * the canonical tool array. Tiers come from the server's exported
 * `TOOL_TIERS` map — never a second hand-written list; a listed tool
 * with no tier entry fails closed instead of rendering untiered.
 *
 *   node scripts/gen-tools.ts           # (re)write the generated file
 *   node scripts/gen-tools.ts --check   # fail on drift (site build runs this)
 *
 * A hand edit of the generated file, or a schema/description change in
 * `packages/protocol` that is not regenerated, makes `--check` fail.
 * Requires `pnpm build` first so the workspace packages' `dist`
 * (protocol, policy-sandbox) exist for the server factory to load.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_PATH = join(REPO_ROOT, "site", "src", "data", "generated", "tools.json");
const REQUEST_TIMEOUT_MS = 15_000;

/** Display tier vocabulary of the frozen ToolTable (design-spec §6.3). */
const DISPLAY_TIER: Readonly<Record<string, string>> = {
  read: "Read-only",
  "code-execution": "Sandboxed run",
};

export interface GeneratedTool {
  name: string;
  purpose: string;
  tier: string;
  protocolTier: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

/** Recursively sort object keys so the hash is key-order independent. */
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonical((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function computeSourceHash(tools: readonly GeneratedTool[]): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical(tools)), "utf8")
    .digest("hex");
}

export function buildGeneratedContent(tools: readonly GeneratedTool[]): string {
  const file = {
    schemaVersion: 1,
    generatedBy: "scripts/gen-tools.ts",
    sourceHash: computeSourceHash(tools),
    tools,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** Verify a generated file's header hash matches its own tool array. */
export function verifyHeaderHash(content: string): boolean {
  try {
    const parsed = JSON.parse(content) as { sourceHash?: unknown; tools?: GeneratedTool[] };
    if (typeof parsed.sourceHash !== "string" || !Array.isArray(parsed.tools)) return false;
    return parsed.sourceHash === computeSourceHash(parsed.tools);
  } catch {
    return false;
  }
}

type RpcMessage = Record<string, unknown>;

/** Minimal in-memory MCP transport pair (no SDK client dependency). */
class MemoryTransport {
  onmessage: ((message: RpcMessage) => void) | undefined;
  onerror: ((error: Error) => void) | undefined;
  onclose: (() => void) | undefined;
  peer: MemoryTransport | undefined;

  async start(): Promise<void> {}
  async send(message: RpcMessage): Promise<void> {
    const peer = this.peer;
    queueMicrotask(() => peer?.onmessage?.(message));
  }
  async close(): Promise<void> {
    this.onclose?.();
  }
}

function linkedPair(): [MemoryTransport, MemoryTransport] {
  const a = new MemoryTransport();
  const b = new MemoryTransport();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

async function listToolsFromServer(): Promise<unknown[]> {
  let mod: typeof import("../packages/mcp/src/index.ts");
  try {
    mod = await import("../packages/mcp/src/index.ts");
  } catch (error) {
    console.error(
      "[gen-tools] cannot load packages/mcp server factory (run `pnpm build` first so dist exists)",
      error,
    );
    process.exit(3);
  }
  const { createSkottMcpServer, TOOL_TIERS } = mod;
  const server = createSkottMcpServer({
    projectRoot: REPO_ROOT,
    info: {
      skottVersion: "0.1.0",
      schemaVersion: 1,
      compilerRev: "0".repeat(40),
      edition: "0.1",
    },
    lemmaSearcher: { search: () => [] },
  });
  const [serverTransport, clientTransport] = linkedPair();
  const pending = new Map<number, (msg: RpcMessage) => void>();
  clientTransport.onmessage = (message) => {
    const id = message.id;
    if (typeof id === "number") {
      const resolve = pending.get(id);
      if (resolve) {
        pending.delete(id);
        resolve(message);
      }
    }
  };
  const request = (id: number, method: string, params?: unknown): Promise<RpcMessage> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`[gen-tools] ${method} timed out after ${REQUEST_TIMEOUT_MS}ms`)),
        REQUEST_TIMEOUT_MS,
      );
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      void clientTransport
        .send({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        })
        .catch((error: unknown) => {
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        });
    });
  try {
    await server.connect(serverTransport as never);
    const init = await request(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "gen-tools", version: "0" },
    });
    if (init.error !== undefined || init.result === undefined) {
      throw new Error(`[gen-tools] initialize failed: ${JSON.stringify(init.error ?? init)}`);
    }
    await clientTransport.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    const listed = await request(2, "tools/list", {});
    if (listed.error !== undefined || listed.result === undefined) {
      throw new Error(`[gen-tools] tools/list failed: ${JSON.stringify(listed.error ?? listed)}`);
    }
    const tools = (listed.result as { tools?: unknown }).tools;
    if (!Array.isArray(tools) || tools.length === 0) {
      throw new Error("[gen-tools] tools/list returned no tools (fail closed)");
    }
    return tools.map((tool) => {
      const record = tool as Record<string, unknown>;
      const name = record.name;
      if (typeof name !== "string" || name.length === 0) {
        throw new Error("[gen-tools] tools/list entry without a name (fail closed)");
      }
      const protocolTier: string | undefined = (TOOL_TIERS as Readonly<Record<string, string>>)[
        name
      ];
      if (protocolTier === undefined) {
        throw new Error(
          `[gen-tools] tool ${name} has no TOOL_TIERS entry in packages/mcp (fail closed)`,
        );
      }
      const tier: string | undefined = DISPLAY_TIER[protocolTier];
      if (tier === undefined) {
        throw new Error(
          `[gen-tools] tool ${name} tier ${JSON.stringify(protocolTier)} has no frozen display tier (fail closed)`,
        );
      }
      if (typeof record.description !== "string") {
        throw new Error(`[gen-tools] tool ${name} without a description (fail closed)`);
      }
      const isRecord = (v: unknown): v is Record<string, unknown> =>
        v !== null && typeof v === "object" && !Array.isArray(v);
      if (!isRecord(record.inputSchema) || !isRecord(record.outputSchema)) {
        throw new Error(`[gen-tools] tool ${name} without input/output schema (fail closed)`);
      }
      const generated: GeneratedTool = {
        name,
        purpose: record.description,
        tier,
        protocolTier,
        inputSchema: record.inputSchema,
        outputSchema: record.outputSchema,
      };
      return generated;
    });
  } finally {
    await clientTransport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  const check = argv.includes("--check");
  const tools = (await listToolsFromServer()) as GeneratedTool[];
  const generated = buildGeneratedContent(tools);
  if (check) {
    if (!existsSync(OUT_PATH)) {
      console.error(
        `[gen-tools] generated tool list missing: ${OUT_PATH} (run \`node scripts/gen-tools.ts\`)`,
      );
      return 1;
    }
    const actual = readFileSync(OUT_PATH, "utf8");
    if (!verifyHeaderHash(actual)) {
      console.error(
        "[gen-tools] sourceHash in site/src/data/generated/tools.json does not match its tools (hand edit? run `node scripts/gen-tools.ts`)",
      );
      return 1;
    }
    if (actual !== generated) {
      console.error(
        "[gen-tools] drift: site/src/data/generated/tools.json differs from the real server tools/list (schema changed or hand edit; run `node scripts/gen-tools.ts`)",
      );
      return 1;
    }
    console.log(`[gen-tools] ok: ${tools.length} tools in sync`);
    return 0;
  }
  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, generated, "utf8");
  console.log(`[gen-tools] wrote ${OUT_PATH} (${tools.length} tools)`);
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error("[gen-tools] failed", error);
      process.exit(1);
    },
  );
}
