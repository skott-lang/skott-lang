import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CheckOutputSchema,
  DiagnosticSchema,
  ErrorObjectSchema,
  PendingProofsOutputSchema,
  type CallToolResult,
} from "../../protocol/src/index.ts";
import { parseDiagnostics } from "../../compiler-adapter/src/index.ts";
import { mapAdapterDiagnostic, prepareSources } from "../../cli/src/transpile.ts";
import { createSkottMcpServer, type SkottMcpDeps } from "../src/server.ts";

const HERE = join(fileURLToPath(new URL(".", import.meta.url)));
const REPO_ROOT = join(HERE, "..", "..", "..");
/** Injected `.skott` failing cases live in `corpus/failing/skott-<id>/` (E02-S09). */
const FAILING_DIR = join(REPO_ROOT, "corpus", "failing");
function failingSkottCaseDir(caseId: string): string {
  return join(FAILING_DIR, `skott-${caseId}`);
}
const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";
const INFO = { skottVersion: "0.1.0", schemaVersion: 1 as const, compilerRev: REV, edition: "0.1" };

function tempProject(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "skott-mcp-"));
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, text);
  }
  return root;
}

function grammarText(): string {
  return readFileSync(join(REPO_ROOT, "docs", "grammar-coverage.md"), "utf8");
}

function baseDeps(root: string, over: Partial<SkottMcpDeps> = {}): SkottMcpDeps {
  return {
    projectRoot: root,
    info: INFO,
    readTools: { grammarTableText: grammarText() },
    check: async () => ({ diagnostics: [], artifacts: [], accepted: true, exit: 0 }),
    build: async () => ({ diagnostics: [], artifacts: [], ok: true, exit: 0 }),
    lemmaSearcher: { search: () => [] },
    ...over,
  };
}

async function connect(
  deps: SkottMcpDeps,
): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = createSkottMcpServer(deps);
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function textOf(result: CallToolResult): string {
  const first = result.content[0];
  assert.equal(first?.type, "text");
  return first?.type === "text" ? first.text : "";
}

/** Seed a finished proved job (job.json + spec.json + result.json + one log entry). */
function seedProvedJob(root: string, diagnostics: unknown[] = []): string {
  const jobId = "01JMCPJOB0000000000000001";
  const dir = join(root, ".skott", "jobs", jobId);
  mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString();
  const job = {
    schemaVersion: 1,
    id: jobId,
    kind: "check",
    state: "succeeded",
    createdAt: ts,
    startedAt: ts,
    endedAt: ts,
    host: "testhost",
    progress: { seq: 1, phase: "succeeded", pct: 100, lastLine: "exit 0" },
    result: { exit: 0, diagnostics, artifacts: [] },
    logPath: join(dir, "log.ndjson"),
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  writeFileSync(join(dir, "result.json"), JSON.stringify(job.result));
  writeFileSync(join(dir, "spec.json"), JSON.stringify({ command: "check", mode: "proved" }));
  writeFileSync(
    join(dir, "log.ndjson"),
    `${JSON.stringify({ seq: 1, ts, phase: "succeeded", pct: 100, lastLine: "exit 0", severity: "info" })}\n`,
  );
  return jobId;
}

test("AC1: tools/list returns every shipped tool; snapshot compare", async () => {
  const root = tempProject();
  try {
    const { client, close } = await connect(baseDeps(root));
    try {
      assert.equal(client.getServerVersion()?.name, "skott");
      assert.equal(client.getServerCapabilities()?.tools?.listChanged, true);
      const listed = await client.listTools();
      const canonical = [...listed.tools]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          outputSchema: t.outputSchema,
        }));
      assert.deepEqual(
        canonical.map((t) => t.name),
        [
          "skott_audit_proof",
          "skott_build",
          "skott_check",
          "skott_explain_syntax",
          "skott_get_job",
          "skott_lookup_contract",
          "skott_lookup_lemma",
          "skott_pending_proofs",
        ],
      );
      for (const t of canonical) {
        assert.equal(t.inputSchema.type, "object", `${t.name} inputSchema`);
        assert.ok(t.outputSchema !== undefined, `${t.name} outputSchema present`);
      }
      const snapshotPath = join(HERE, "tools-snapshot.json");
      const rendered = `${JSON.stringify(canonical, null, 2)}\n`;
      if (process.env.SKOTT_UPDATE_SNAPSHOT === "1") {
        writeFileSync(snapshotPath, rendered);
      }
      assert.equal(
        rendered,
        readFileSync(snapshotPath, "utf8"),
        "tools snapshot (update: SKOTT_UPDATE_SNAPSHOT=1)",
      );
    } finally {
      await close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC2: result shape {structuredContent, content:[text]}; 2 of 4 calls are ErrorObject errors", async () => {
  const root = tempProject({ "main.skott": "pub total fn Inc(x: u32): u32\n{\n    x + 1\n}\n" });
  try {
    const { client, close } = await connect(baseDeps(root));
    try {
      // 1: success check
      const ok = await client.callTool({
        name: "skott_check",
        arguments: { paths: ["main.skott"] },
      });
      assert.notEqual(ok.isError, true);
      const parsed = CheckOutputSchema.parse(ok.structuredContent);
      assert.deepEqual(JSON.parse(textOf(ok)), parsed);
      // 2: success explain (generated from the real grammar table)
      const explained = await client.callTool({
        name: "skott_explain_syntax",
        arguments: { topic: "parseFile" },
      });
      assert.notEqual(explained.isError, true);
      assert.equal(typeof explained.structuredContent?.text, "string");
      // 3: error — unknown topic
      const badTopic = await client.callTool({
        name: "skott_explain_syntax",
        arguments: { topic: "no-such-topic-zzz" },
      });
      assert.equal(badTopic.isError, true);
      const err1 = ErrorObjectSchema.parse(JSON.parse(textOf(badTopic)));
      assert.equal(err1.code, "UNKNOWN_TOPIC");
      // 4: error — unknown job
      const badJob = await client.callTool({
        name: "skott_get_job",
        arguments: { jobId: "01JMISSINGJOB000000000001" },
      });
      assert.equal(badJob.isError, true);
      const err2 = ErrorObjectSchema.parse(JSON.parse(textOf(badJob)));
      assert.equal(err2.code, "JOB_NOT_FOUND");
    } finally {
      await close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC3: failing check returns Diagnostic[] in .skott coordinates with raw carried as data (r38 capture corpus)", async () => {
  const caseDir = failingSkottCaseDir("c05-proof-inc");
  // expected.line is the failing ensures CLAUSE line (E02-S09), not the
  // function head the raw `.rt` diagnostic points at (expected.rtLine).
  const expected = JSON.parse(readFileSync(join(caseDir, "expected.json"), "utf8")) as {
    code: string;
    file: string;
    line: number;
    column: number;
    rtLine: number;
  };
  const edit = JSON.parse(readFileSync(join(caseDir, "edit.json"), "utf8")) as {
    source: string;
    edits: { old: string; new: string }[];
  };
  let src = readFileSync(join(REPO_ROOT, edit.source), "utf8");
  for (const e of edit.edits) {
    assert.ok(src.includes(e.old), "corpus edit anchor present");
    src = src.replace(e.old, e.new);
  }
  const compilerText = readFileSync(join(caseDir, "compiler.txt"), "utf8");
  const root = tempProject({ "main.skott": src });
  try {
    // Test-double runner: real transpile (prepareSources) + real r38
    // compiler capture parsed by the adapter parser, mapped back
    // through mapAdapterDiagnostic — the same function the MCP check
    // runner uses, which passes diagnostic.goal.text into
    // mapDiagnostic so proof diagnostics land on the failing clause.
    const checkRunner: SkottMcpDeps["check"] = async () => {
      const prepared = prepareSources([{ path: "main.skott", content: src }], {
        root,
        edition: "0.1",
      });
      assert.equal(prepared.failed, false);
      const compilerPath = prepared.compilerSources[0]?.path ?? "";
      const rtDiagnostics = parseDiagnostics(REV, compilerText);
      assert.ok(rtDiagnostics.length >= 1);
      const diagnostics = rtDiagnostics.map((d) => mapAdapterDiagnostic(d, prepared, compilerPath));
      return { diagnostics, artifacts: [], accepted: false, exit: 1 };
    };
    const { client, close } = await connect(baseDeps(root, { check: checkRunner }));
    try {
      const res = await client.callTool({
        name: "skott_check",
        arguments: { paths: ["main.skott"], mode: "proved" },
      });
      assert.notEqual(res.isError, true, textOf(res));
      const out = CheckOutputSchema.parse(res.structuredContent);
      assert.equal(out.accepted, false);
      assert.ok(out.diagnostics.length >= 1);
      for (const d of out.diagnostics) DiagnosticSchema.parse(d);
      const proof = out.diagnostics.find((d) => d.code === expected.code);
      assert.ok(
        proof !== undefined,
        `expected ${expected.code} among ${out.diagnostics.map((d) => d.code)}`,
      );
      assert.equal(proof.file, expected.file);
      assert.equal(proof.span.startLine, expected.line, "lands on the ensures clause line");
      assert.equal(proof.span.startCol, expected.column);
      assert.equal(proof.rt?.span.startLine, expected.rtLine, "raw .rt span kept at the fn head");
      assert.equal(proof.origin, "skott");
      assert.ok(proof.raw.length > 0, "raw carried inside data");
      assert.ok(proof.raw.includes("inc") || proof.raw.includes("goal"), "raw is compiler text");
    } finally {
      await close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC4: in-progress check returns jobId+progress; pending empty state; policy denial is POLICY_DENIED", async () => {
  const root = tempProject({
    "main.skott":
      "pub total fn Inc(x: u32): u32\n  requires x < 255;\n  ensures result == x + 1;\n{\n    x + 1\n}\n",
  });
  try {
    const jobId = seedProvedJob(root);
    let runnerCalls = 0;
    const checkRunner: SkottMcpDeps["check"] = async ({ wait }) => {
      runnerCalls++;
      if (!wait) {
        return {
          diagnostics: [],
          artifacts: [],
          jobId,
          progress: { seq: 1, phase: "queued", lastLine: "job created; host starting" },
        };
      }
      return { diagnostics: [], artifacts: [], accepted: true, exit: 0 };
    };
    const { client, close } = await connect(baseDeps(root, { check: checkRunner }));
    try {
      const prog = await client.callTool({
        name: "skott_check",
        arguments: { paths: ["main.skott"], wait: false },
      });
      assert.notEqual(prog.isError, true, textOf(prog));
      const progOut = CheckOutputSchema.parse(prog.structuredContent);
      assert.equal(progOut.jobId, jobId);
      assert.equal(progOut.progress?.phase, "queued");
      const view = await client.callTool({ name: "skott_get_job", arguments: { jobId } });
      assert.notEqual(view.isError, true, textOf(view));
      assert.equal(view.structuredContent?.state, "succeeded");
      assert.equal((view.structuredContent?.result as { exit?: number })?.exit, 0);
      const pending = await client.callTool({ name: "skott_pending_proofs", arguments: {} });
      assert.notEqual(pending.isError, true, textOf(pending));
      const pendingOut = PendingProofsOutputSchema.parse(pending.structuredContent);
      assert.equal(pendingOut.state, "empty");
      assert.deepEqual(pendingOut.items, []);
      assert.deepEqual(pendingOut.counts, {});
      const before = runnerCalls;
      const denied = await client.callTool({
        name: "skott_check",
        arguments: { paths: ["../escape.skott"] },
      });
      assert.equal(denied.isError, true);
      const err = ErrorObjectSchema.parse(JSON.parse(textOf(denied)));
      assert.equal(err.code, "POLICY_DENIED");
      assert.equal(err.tier, "code-execution");
      assert.equal(runnerCalls, before);
    } finally {
      await close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

interface RpcFrame {
  jsonrpc?: string;
  id?: number | string;
  result?: Record<string, unknown>;
}

test("AC6: spawned stdio server writes only protocol frames to stdout", async () => {
  const root = tempProject({ "main.skott": "x\n" });
  const home = mkdtempSync(join(tmpdir(), "skott-mcp-home-"));
  const fixture = join(HERE, "fixtures", "mcp-stdio-double.ts");
  const child = spawn(process.execPath, [fixture], {
    cwd: root,
    env: { ...process.env, HOME: home },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (c: string) => {
    stdout += c;
  });
  child.stderr.on("data", (c: string) => {
    stderr += c;
  });
  const exited = new Promise<number>((resolve) => {
    child.once("exit", (code) => resolve(code ?? -1));
  });
  const send = (frame: unknown): void => {
    child.stdin.write(`${JSON.stringify(frame)}\n`);
  };
  try {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "spawn-test", version: "1" },
      },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "skott_check", arguments: { paths: ["main.skott"] } },
    });
    const frames = (): RpcFrame[] =>
      stdout
        .split("\n")
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l) as RpcFrame);
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      let got: RpcFrame[] = [];
      try {
        got = frames();
      } catch {
        got = [];
      }
      if ([1, 2, 3].every((id) => got.some((f) => f.id === id))) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    child.stdin.end();
    const code = await Promise.race([
      exited,
      new Promise<number>((resolve) => setTimeout(() => resolve(-99), 10_000)),
    ]);
    if (code === -99) child.kill("SIGKILL");
    assert.equal(code, 0, `server exit (stderr: ${stderr.slice(0, 500)})`);
    assert.equal(stdout.charAt(0), "{", "first stdout byte");
    const got = frames();
    assert.ok(got.length >= 3);
    for (const f of got) assert.equal(f.jsonrpc, "2.0");
    assert.ok(!stdout.includes("STDOUT-POISON"), "console.log poison stayed off stdout");
    assert.ok(stderr.includes("STDOUT-POISON"), "redirected log reached stderr");
    const init = got.find((f) => f.id === 1);
    assert.ok(init?.result !== undefined, "initialize result");
    assert.equal(init.result.skottVersion, INFO.skottVersion);
    assert.equal(init.result.schemaVersion, 1);
    assert.equal(init.result.compilerRev, REV);
    assert.equal(init.result.edition, INFO.edition);
    const caps = init.result.capabilities as Record<string, unknown> | undefined;
    assert.equal((caps?.tools as Record<string, unknown>)?.listChanged, true);
    const call = got.find((f) => f.id === 3);
    const callResult = call?.result as
      { structuredContent?: { diagnostics?: unknown[] } } | undefined;
    assert.ok(
      (callResult?.structuredContent?.diagnostics?.length ?? 0) >= 1,
      "failing check diagnostics",
    );
  } finally {
    child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
