import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultGateSeams, type GateSeams } from "../../policy-sandbox/src/index.ts";
import type {
  Decision,
  LlmCompletionRequest,
  LlmCompletionResult,
  LlmProvider,
} from "../../protocol/src/index.ts";
import {
  createHttpLlmProvider,
  escalationPreviewLine,
  estimateTokensBytes4,
  estimateTokensChars4,
  redactApiKey,
  runExecutionLoop,
  type ExecutionLoopOptions,
} from "../src/index.ts";

function gate(over: Partial<GateSeams> = {}): GateSeams {
  return {
    ...defaultGateSeams(),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    openDevTty: () => false,
    promptYes: () => "yes\n",
    getEuid: () => 1001,
    hostname: () => "testhost",
    sandboxAvailable: () => false,
    now: () => "2026-01-01T00:00:00.000Z",
    writeStderr: () => {},
    ...over,
  };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, writeOut: (t: string) => out.push(t), writeErr: (t: string) => err.push(t) };
}

function plan(decisions: (Decision | null)[]) {
  let i = 0;
  return async (): Promise<Decision | null> => (i < decisions.length ? decisions[i++]! : null);
}

const escalate = (rationale = "stuck"): Decision =>
  ({ kind: "escalate", rationale, reason: "needs-stronger-model" }) as Decision;

/** Counting stub provider (AC1): records requests, answers with fixed usage. */
class StubProvider implements LlmProvider {
  readonly provider = "stub-cloud";
  readonly modelSnapshotId = "stub-snapshot-2026-01-01";
  readonly temperature = 0;
  requests: LlmCompletionRequest[] = [];
  failWith: Error | null = null;
  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    this.requests.push(request);
    if (this.failWith !== null) throw this.failWith;
    return {
      text: "stub reply",
      toolCalls: [],
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        cacheReadTokens: 3,
        cacheWriteTokens: 2,
        reasoningTokens: 5,
      },
      modelSnapshotId: this.modelSnapshotId,
      temperature: this.temperature,
    };
  }
}

function loopOpts(root: string, over: Partial<ExecutionLoopOptions>): ExecutionLoopOptions {
  return { nextDecision: plan([escalate()]), projectRoot: root, gate: gate(), ...over };
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

test("AC1/AC1b: preview names payload, provider, snapshot and estimate; 0 requests without --yes (no TTY), 1 with --yes", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-esc-ac1-"));
  try {
    const stub = new StubProvider();
    const payload = "please repair this proof goal";
    const c1 = capture();
    const r1 = await runExecutionLoop(
      loopOpts(root, { escalationProvider: stub, escalationPayload: payload, ...c1 }),
    );
    assert.equal(r1.exit, 4, "no-TTY without --yes denied (AC3) with exit 4");
    assert.equal(r1.escalations, 0);
    assert.equal(stub.requests.length, 0, "0 requests without --yes");
    const preview = c1.out.find((l) => l.startsWith("escalate preview:"));
    assert.ok(preview !== undefined, `preview line shown: ${JSON.stringify(c1.out)}`);
    assert.ok(!preview.includes("\n"), "preview is one line");
    assert.ok(preview.includes("stub-cloud"), "preview names the provider");
    assert.ok(preview.includes("stub-snapshot-2026-01-01"), "preview names the model snapshot");
    assert.ok(preview.includes(payload), "preview names what is sent");
    assert.ok(preview.includes("estimate"), "token figure labelled estimate (AC1b)");
    assert.ok(
      preview.includes(`~${estimateTokensBytes4(payload)} tokens (estimate, UTF-8 bytes/4)`),
      `estimate is UTF-8 bytes/4: ${preview}`,
    );

    const c2 = capture();
    const r2 = await runExecutionLoop(
      loopOpts(root, { escalationProvider: stub, escalationPayload: payload, yes: true, ...c2 }),
    );
    assert.equal(r2.exit, 0);
    assert.equal(r2.escalations, 1);
    assert.equal(stub.requests.length, 1, "exactly 1 request with --yes");
    assert.equal(
      stub.requests[0]?.messages[0]?.content,
      payload,
      "the previewed payload is what was sent",
    );
    assert.ok(
      c2.out.some((l) => l.includes("provider-reported usage input 11 output 7")),
      "usage reported back",
    );

    // Audit: provider + estimate + decision stored, never payload content.
    const audit = readFileSync(join(root, ".skott", "audit.log"), "utf8");
    assert.ok(audit.includes('"provider":"stub-cloud"'), "audit stores provider");
    assert.ok(
      audit.includes(`"estimateTokens":${estimateTokensBytes4(payload)}`),
      "audit stores estimate",
    );
    assert.ok(
      audit.includes('"escalationReason":"needs-stronger-model"'),
      "audit stores decision reason",
    );
    assert.ok(!audit.includes(payload), "audit never stores payload content");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC1: per-project allow sends without --yes; TTY yes sends, TTY no denies; dryRun sends nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-esc-allow-"));
  try {
    const stub = new StubProvider();
    const rAllow = await runExecutionLoop(
      loopOpts(root, { escalationProvider: stub, projectEscalationAllow: true, ...capture() }),
    );
    assert.equal(rAllow.exit, 0);
    assert.equal(stub.requests.length, 1, "per-project allow: 1 request without --yes");

    const ttyYes = new StubProvider();
    const rTtyYes = await runExecutionLoop(
      loopOpts(root, {
        escalationProvider: ttyYes,
        gate: gate({
          stdinIsTTY: true,
          stdoutIsTTY: true,
          openDevTty: () => true,
          promptYes: () => "yes\n",
        }),
        ...capture(),
      }),
    );
    assert.equal(rTtyYes.exit, 0);
    assert.equal(ttyYes.requests.length, 1, "TTY yes: 1 request");

    const ttyNo = new StubProvider();
    const c3 = capture();
    const rTtyNo = await runExecutionLoop(
      loopOpts(root, {
        escalationProvider: ttyNo,
        gate: gate({
          stdinIsTTY: true,
          stdoutIsTTY: true,
          openDevTty: () => true,
          promptYes: () => "no\n",
        }),
        ...c3,
      }),
    );
    assert.equal(rTtyNo.exit, 4, "TTY no denied exit 4");
    assert.equal(ttyNo.requests.length, 0, "TTY no: 0 requests");

    const dry = new StubProvider();
    const rDry = await runExecutionLoop(
      loopOpts(root, { escalationProvider: dry, dryRun: true, yes: true, ...capture() }),
    );
    assert.equal(rDry.exit, 0);
    assert.equal(dry.requests.length, 0, "dryRun previews only: 0 requests");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC4: ceiling 100 refuses escalation naming the ceiling, 0 requests; provider failure exits 3 after exactly 1 attempt", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-esc-ac4-"));
  try {
    const stub = new StubProvider();
    const longPayload = "x".repeat(500); // estimate 125 > ceiling 100
    const c1 = capture();
    const r1 = await runExecutionLoop(
      loopOpts(root, {
        escalationProvider: stub,
        escalationPayload: longPayload,
        tokenCeiling: 100,
        yes: true,
        ...c1,
      }),
    );
    assert.equal(r1.exit, 4, "ceiling refusal exits 4");
    assert.equal(stub.requests.length, 0, "nothing sent when escalation would exceed the ceiling");
    assert.ok(
      c1.err.some((l) => l.includes("tokenCeiling") && l.includes("100")),
      `ceiling named: ${JSON.stringify(c1.err)}`,
    );
    assert.ok(
      c1.out.some((l) => l.startsWith("escalate preview:")),
      "preview still shown before refusal",
    );

    const failing = new StubProvider();
    failing.failWith = new Error("upstream down");
    const c2 = capture();
    const r2 = await runExecutionLoop(
      loopOpts(root, { escalationProvider: failing, yes: true, ...c2 }),
    );
    assert.equal(r2.exit, 3, "provider failure exits 3");
    assert.equal(failing.requests.length, 1, "exactly one attempt, no retry storm");
    assert.equal(r2.escalations, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC1/AC2: gated send with no provider configured exits 3 sending nothing; audit failure fails closed (0 requests)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-esc-noprov-"));
  try {
    const c1 = capture();
    const r1 = await runExecutionLoop(
      loopOpts(root, { yes: true, escalationProviderName: "anthropic", ...c1 }),
    );
    assert.equal(r1.exit, 3, "no provider wired: exit 3");
    assert.ok(
      c1.err.some((l) => l.includes("not configured")),
      JSON.stringify(c1.err),
    );
    assert.ok(
      c1.out.some((l) => l.includes("anthropic")),
      "preview still names the configured provider",
    );

    // Audit failure: .skott exists as a regular file, so the append cannot proceed.
    const blocked = mkdtempSync(join(tmpdir(), "skott-esc-audit-"));
    writeFileSync(join(blocked, ".skott"), "not a directory");
    const stub = new StubProvider();
    const r2 = await runExecutionLoop(
      loopOpts(blocked, { escalationProvider: stub, yes: true, ...capture() }),
    );
    assert.equal(r2.exit, 3, "audit failure denies exit 3");
    assert.equal(stub.requests.length, 0, "nothing sent when the audit append fails (fail closed)");
    rmSync(blocked, { recursive: true, force: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC2: planted key read from the named env var at call time only; absent from .skott/ and config dir after a gated send", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-esc-key-"));
  const home = mkdtempSync(join(tmpdir(), "skott-esc-home-"));
  try {
    mkdirSync(join(home, ".config", "skott"), { recursive: true });
    writeFileSync(
      join(home, ".config", "skott", "config.toml"),
      '[escalation]\nprovider = "stub-cloud"\napiKeyEnv = "PLANTED_ESC_KEY"\n',
    );
    // Env starts empty: the provider must read the key at CALL time, not construction time.
    const env: Record<string, string | undefined> = {};
    let fetchCalls = 0;
    let sawAuth: string | undefined;
    const fakeFetch: typeof fetch = async (_url, init) => {
      fetchCalls++;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      sawAuth = headers.authorization;
      return new Response(
        JSON.stringify({
          model: "stub-snapshot-2026-01-01",
          choices: [{ message: { content: "ok", tool_calls: [] } }],
          usage: {
            prompt_tokens: 20,
            completion_tokens: 5,
            prompt_tokens_details: { cached_tokens: 4 },
            completion_tokens_details: { reasoning_tokens: 2 },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const provider = createHttpLlmProvider({
      provider: "stub-cloud",
      endpoint: "https://provider.invalid/v1",
      modelSnapshotId: "stub-snapshot-2026-01-01",
      apiKeyEnv: "PLANTED_ESC_KEY",
      env,
      fetchFn: fakeFetch,
    });
    // Missing key at call time: fail closed, transport never touched.
    await assert.rejects(
      provider.complete({ messages: [{ role: "user", content: "hi" }] }),
      /not set/,
    );
    assert.equal(fetchCalls, 0, "missing key: nothing sent");

    const PLANTED = "sk-planted-escalation-key-0123456789abcdef";
    env.PLANTED_ESC_KEY = PLANTED;
    const stubDecisions = plan([escalate()]);
    const c = capture();
    const r = await runExecutionLoop({
      nextDecision: stubDecisions,
      projectRoot: root,
      gate: gate(),
      yes: true,
      escalationProvider: provider,
      escalationPayload: "send this context please",
      ...c,
    });
    assert.equal(r.exit, 0);
    assert.equal(r.escalations, 1);
    assert.equal(fetchCalls, 1, "exactly one provider request");
    assert.equal(sawAuth, `Bearer ${PLANTED}`, "key read from env at call time and used as bearer");
    assert.ok(
      c.out.some((l) => l.includes("cache-write 0") && l.includes("reasoning 2")),
      "usage buckets normalised",
    );

    const searched = [...walk(join(root, ".skott")), ...walk(join(home, ".config", "skott"))];
    assert.ok(searched.length > 0, "audit/config files exist to grep");
    for (const file of searched) {
      assert.ok(
        !readFileSync(file, "utf8").includes(PLANTED),
        `${file} must not contain the planted key`,
      );
    }
    for (const line of [...c.out, ...c.err]) {
      assert.ok(!line.includes(PLANTED), "key never appears in output");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("AC1a/AC1b units: preview builder is one line with estimate; estimateTokensChars4 rounds up", () => {
  const d = escalate("why") as Extract<Decision, { kind: "escalate" }>;
  const line = escalationPreviewLine({
    decision: d,
    payload: "line one\nline two",
    provider: "prov",
    modelSnapshotId: "snap-1",
  });
  assert.ok(!line.includes("\n"), "one line even for multi-line payloads");
  assert.ok(line.includes("line one line two"), "payload snippet flattened");
  assert.ok(line.includes("(estimate, UTF-8 bytes/4)"), "estimate labelled");
  assert.equal(estimateTokensBytes4(""), 0);
  assert.equal(estimateTokensBytes4("abcd"), 1);
  assert.equal(estimateTokensBytes4("abcde"), 2);
  // UTF-8 bytes, not characters: "é" is 2 bytes, "ก" (Thai) is 3 bytes.
  // The deprecated alias must agree (same documented proxy).
  assert.equal(estimateTokensBytes4("\u00e9".repeat(4)), 2, "4x 2-byte chars = 8 bytes -> 2");
  assert.equal(estimateTokensBytes4("\u0e01".repeat(4)), 3, "4x 3-byte chars = 12 bytes -> 3");
  assert.equal(estimateTokensChars4("\u0e01".repeat(4)), 3, "alias agrees with the bytes proxy");
  assert.equal(redactApiKey("a SECRET b SECRET", "SECRET"), "a [redacted] b [redacted]");
  assert.equal(redactApiKey("unchanged", undefined), "unchanged");
  assert.equal(redactApiKey("unchanged", ""), "unchanged");
});

test("AC4 boundary: multibyte payload refused at ceiling 100 by UTF-8 estimate (chars/4 would have sent it)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-esc-ac4-bytes-"));
  try {
    const stub = new StubProvider();
    // 140 Thai chars: chars/4 = 35 tokens (would send), UTF-8 bytes/4 =
    // ceil(420/4) = 105 > ceiling 100 (must refuse, naming the ceiling).
    const payload = "\u0e01".repeat(140);
    assert.equal(Math.ceil(payload.length / 4), 35);
    assert.equal(estimateTokensBytes4(payload), 105);
    const c = capture();
    const r = await runExecutionLoop(
      loopOpts(root, {
        escalationProvider: stub,
        escalationPayload: payload,
        tokenCeiling: 100,
        yes: true,
        ...c,
      }),
    );
    assert.equal(r.exit, 4, "byte-estimate exceeds ceiling 100: refused exit 4");
    assert.equal(stub.requests.length, 0, "nothing sent");
    assert.ok(
      c.err.some((l) => l.includes("tokenCeiling") && l.includes("100") && l.includes("105")),
      `ceiling + estimate named: ${JSON.stringify(c.err)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Start a real local HTTP stub provider on an ephemeral port (AC1/AC2). */
async function startHttpStub(
  handler: (reqCount: number) => { status: number; body: unknown },
): Promise<{ server: Server; endpoint: string; count: () => number }> {
  let count = 0;
  const server = createServer((req, res) => {
    count++;
    void req.resume();
    const { status, body } = handler(count);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, endpoint: `http://127.0.0.1:${port}/v1`, count: () => count };
}

const okReply = {
  model: "stub-snapshot-2026-01-01",
  choices: [{ message: { content: "ok", tool_calls: [] } }],
  usage: { prompt_tokens: 20, completion_tokens: 5 },
};

test("AC1/AC2/AC3 against a real local HTTP stub: 0 requests without --yes, 1 with --yes; planted key in no file", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-esc-http-"));
  const home = mkdtempSync(join(tmpdir(), "skott-esc-http-home-"));
  const stub = await startHttpStub(() => ({ status: 200, body: okReply }));
  const PLANTED = "sk-planted-http-key-0123456789abcdef";
  try {
    // Config dir names the env var only (never holds a key value).
    mkdirSync(join(home, ".config", "skott"), { recursive: true });
    writeFileSync(
      join(home, ".config", "skott", "config.toml"),
      '[escalation]\nprovider = "stub-cloud"\napiKeyEnv = "PLANTED_HTTP_KEY"\n',
    );
    const provider = createHttpLlmProvider({
      provider: "stub-cloud",
      endpoint: stub.endpoint,
      modelSnapshotId: "stub-snapshot-2026-01-01",
      apiKeyEnv: "PLANTED_HTTP_KEY",
      env: { PLANTED_HTTP_KEY: PLANTED },
    });
    const c1 = capture();
    const r1 = await runExecutionLoop(
      loopOpts(root, { escalationProvider: provider, escalationPayload: "repair me", ...c1 }),
    );
    assert.equal(r1.exit, 4, "no TTY, no --yes: denied exit 4 (AC3)");
    assert.equal(stub.count(), 0, "stub logged 0 requests without --yes");

    const c2 = capture();
    const r2 = await runExecutionLoop(
      loopOpts(root, {
        escalationProvider: provider,
        escalationPayload: "repair me",
        yes: true,
        ...c2,
      }),
    );
    assert.equal(r2.exit, 0);
    assert.equal(stub.count(), 1, "stub logged exactly 1 request with --yes");

    const searched = [...walk(join(root, ".skott")), ...walk(join(home, ".config", "skott"))];
    assert.ok(searched.length > 0, "audit/config files exist to grep");
    for (const file of searched) {
      assert.ok(!readFileSync(file, "utf8").includes(PLANTED), `${file} must not contain the key`);
    }
    for (const line of [...c1.out, ...c1.err, ...c2.out, ...c2.err]) {
      assert.ok(!line.includes(PLANTED), "key never appears in output");
    }
  } finally {
    await new Promise<void>((resolve) => stub.server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("AC2: provider 401 (body echoing the planted key) never shows the key — message, logs, loop output, audit", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-esc-401-"));
  const PLANTED = "sk-planted-401-key-fedcba9876543210";
  const stub = await startHttpStub(() => ({
    status: 401,
    body: { error: { message: `invalid api key ${PLANTED}` } },
  }));
  const logged: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
  };
  try {
    const provider = createHttpLlmProvider({
      provider: "stub-cloud",
      endpoint: stub.endpoint,
      modelSnapshotId: "stub-snapshot-2026-01-01",
      apiKeyEnv: "PLANTED_401_KEY",
      env: { PLANTED_401_KEY: PLANTED },
    });
    // Direct call: the thrown message names HTTP 401, never the key.
    await assert.rejects(
      provider.complete({ messages: [{ role: "user", content: "hi" }] }),
      (e: unknown) => {
        assert.ok(e instanceof Error && e.message.includes("401"), `401 named: ${String(e)}`);
        assert.ok(!e.message.includes(PLANTED), "thrown message must not contain the key");
        return true;
      },
    );
    assert.equal(stub.count(), 1, "exactly one attempt, no retry");

    // Transport-throw path: an error embedding the key is scrubbed in log + message.
    const throwing = createHttpLlmProvider({
      provider: "stub-cloud",
      endpoint: "https://provider.invalid/v1",
      modelSnapshotId: "stub-snapshot-2026-01-01",
      apiKeyEnv: "PLANTED_401_KEY",
      env: { PLANTED_401_KEY: PLANTED },
      fetchFn: async () => {
        throw new Error(`dial failed with ${PLANTED}`);
      },
    });
    await assert.rejects(
      throwing.complete({ messages: [{ role: "user", content: "hi" }] }),
      (e: unknown) => {
        assert.ok(e instanceof Error && !e.message.includes(PLANTED), "message scrubbed");
        return true;
      },
    );

    // Loop path: exit 3, captured output and audit files stay key-free.
    const c = capture();
    const r = await runExecutionLoop(
      loopOpts(root, {
        escalationProvider: provider,
        escalationPayload: "repair me",
        yes: true,
        ...c,
      }),
    );
    assert.equal(r.exit, 3, "provider 401 through the loop exits 3");
    assert.equal(stub.count(), 2, "loop made exactly one more attempt");
    for (const line of [...c.out, ...c.err, ...logged]) {
      assert.ok(!line.includes(PLANTED), `key must not appear in output/log: ${line}`);
    }
    for (const file of walk(join(root, ".skott"))) {
      assert.ok(!readFileSync(file, "utf8").includes(PLANTED), `${file} must not contain the key`);
    }
  } finally {
    console.error = origError;
    await new Promise<void>((resolve) => stub.server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC5: topP and reasoningBudgetTokens are transmitted on the wire (top_p / reasoning.max_tokens) and echoed", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fakeFetch: typeof fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(
      JSON.stringify({
        model: "stub-snapshot-2026-01-01",
        choices: [{ message: { content: "ok", tool_calls: [] } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const provider = createHttpLlmProvider({
    provider: "stub-cloud",
    endpoint: "https://provider.invalid/v1",
    modelSnapshotId: "stub-snapshot-2026-01-01",
    fetchFn: fakeFetch,
  });
  const result = await provider.complete({
    messages: [{ role: "user", content: "hi" }],
    temperature: 0.5,
    topP: 0.9,
    reasoningBudgetTokens: 4096,
  });
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0]!.top_p, 0.9, "top_p must be on the wire");
  assert.deepEqual(bodies[0]!.reasoning, { max_tokens: 4096 });
  assert.equal(result.topP, 0.9);
  assert.equal(result.reasoningBudgetTokens, 4096);
  // Unset sampling params stay unset on the wire (escalation path unchanged).
  await provider.complete({ messages: [{ role: "user", content: "hi" }] });
  assert.ok(!("top_p" in bodies[1]!) && !("reasoning" in bodies[1]!));
  // Invalid values refuse before anything is sent.
  const before = bodies.length;
  await assert.rejects(
    () => provider.complete({ messages: [{ role: "user", content: "hi" }], topP: 0 }),
    /topP/,
  );
  await assert.rejects(
    () =>
      provider.complete({
        messages: [{ role: "user", content: "hi" }],
        reasoningBudgetTokens: 0,
      }),
    /reasoningBudgetTokens/,
  );
  assert.equal(bodies.length, before, "invalid sampling params: nothing sent");
});
