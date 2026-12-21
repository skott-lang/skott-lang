// E06-S03: `skott bake` — stamped proofs, idempotent reruns, tick
// semantics (AC8) and the remote dispatch. The proved check is faked
// through the bakeCheckFn seam (real r38 bakes are exercised by the
// story's live run); transpile, audit, enumeration and proof writing
// are the real code paths.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultGateSeams } from "../../policy-sandbox/src/index.ts";
import { BakedProofSchema, type ContractLink, type Diagnostic } from "../../protocol/src/index.ts";
import { computeTicks, enumerateBakeSamples, relativiseText } from "../src/bake.ts";
import { main } from "../src/index.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";
const SHA = "1fb28353a08fe399666b416240cea931f5c5ded699238903ab9fae31c066abea";

const TWICE = `pub total fn Twice(x: in u32): u32
  requires now(x) < 128;
  ensures result == now(x) + now(x);
{
    *x * 2
}

total fn main(): u8
  ensures result == 6;
{
    Twice(&3) as u8
}
`;

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "skott-bake-"));
  writeFileSync(
    join(root, "skott.toml"),
    `[language]\nedition = "0.1"\n\n[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${SHA}"\n`,
  );
  mkdirSync(join(root, "site/src/data/samples/proofs"), { recursive: true });
  writeFileSync(join(root, "site/src/data/samples/twice.skott"), TWICE);
  writeFileSync(
    join(root, "site/src/data/samples/proofs/Lib.antt"),
    "pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic\n",
  );
  return root;
}

function seams(root: string, extra: Record<string, unknown> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    opts: {
      cwd: root,
      env: {},
      platform: "linux",
      gate: {
        ...defaultGateSeams(),
        stdinIsTTY: false,
        stdoutIsTTY: false,
        openDevTty: () => false,
        getEuid: () => 1001,
        hostname: () => "testhost",
        sandboxAvailable: () => false,
        now: () => "2026-12-21T00:00:00.000Z",
        writeStderr: () => {},
      },
      bakeNow: () => new Date("2026-12-21T00:00:00.000Z"),
      kernelRelease: "5.15.0-208-generic",
      writeOut: (t: string) => out.push(t),
      writeErr: (t: string) => err.push(t),
      ...extra,
    },
  };
}

const okCheck = async () => ({
  accepted: true,
  rows: [
    {
      source: "main.rt",
      kind: "rt" as const,
      unproved: null,
      proved: { ok: true, exitCode: 0, diagnostics: [] },
      verdict: "accepted" as const,
    },
  ],
});

test("AC1/AC8: bake writes a stamped proof with green ticks and the generated .rt", async () => {
  const root = project();
  const { opts } = seams(root, { bakeCheckFn: okCheck });
  const code = await main(["bake"], opts as never);
  assert.equal(code, 0);
  const proof = BakedProofSchema.parse(
    JSON.parse(readFileSync(join(root, "proofs/twice.json"), "utf8")) as unknown,
  );
  assert.equal(proof.stamp.compilerRev, REV);
  assert.equal(proof.stamp.compilerSha256, SHA);
  assert.equal(proof.stamp.skottVersion, "0.1.0");
  assert.equal(proof.stamp.edition, "0.1");
  assert.equal(proof.stamp.date, "2026-12-21");
  assert.equal(proof.stamp.hostKernel, "5.15.0-208-generic");
  assert.ok(
    proof.ticks.length >= 2 && proof.ticks.every((t) => t.status === "proved"),
    `ticks proved: ${JSON.stringify(proof.ticks)}`,
  );
  const rt = readFileSync(join(root, "proofs/twice.rt"), "utf8");
  assert.ok(rt.includes("requires"), "generated .rt carries the contract");
  assert.equal(proof.audit.clean, true);
});

test("AC2: rerun with no change skips (check fn not called again) and prints the skipped count", async () => {
  const root = project();
  let calls = 0;
  const counting = async () => {
    calls++;
    return okCheck();
  };
  const first = seams(root, { bakeCheckFn: counting });
  assert.equal(await main(["bake"], first.opts as never), 0);
  const second = seams(root, { bakeCheckFn: counting });
  assert.equal(await main(["bake"], second.opts as never), 0);
  assert.equal(calls, 1, "second run must not re-check");
  assert.ok(
    second.err.some((l) => l.includes("1 skipped")),
    `skipped count printed: ${second.err.join(" | ")}`,
  );
});

test("AC5: a failing proved check stores the failure with 0 passed ticks and exits 1", async () => {
  const root = project();
  const failing = async () => ({
    accepted: false,
    rows: [
      {
        source: "main.rt",
        kind: "rt" as const,
        unproved: null,
        proved: {
          ok: false,
          exitCode: 1,
          diagnostics: [
            {
              schemaVersion: 1,
              id: "d1",
              severity: "error",
              phase: "proof",
              code: "RATTLE-PROOF",
              message: "goal open at /data/skott-run/SESSION/x.rt for skott@192.168.1.40",
              file: "/data/skott-run/SESSION/x.rt",
              span: { startLine: 1, startCol: 1, endLine: 1, endCol: 2 },
              origin: "rt",
              raw: "error at /data/skott-run/SESSION/x.rt (192.168.1.40)",
              compiler: { repo: "https://github.com/anthropics/rattle", rev: REV },
            },
          ],
        },
        verdict: "rejected" as const,
      },
    ],
  });
  const { opts } = seams(root, { bakeCheckFn: failing });
  assert.equal(await main(["bake"], opts as never), 1);
  const text = readFileSync(join(root, "proofs/twice.json"), "utf8");
  const proof = BakedProofSchema.parse(JSON.parse(text) as unknown);
  assert.equal(proof.ticks.filter((t) => t.status === "proved").length, 0);
  assert.equal(proof.check.exit, 1);
  assert.equal(proof.diagnostics.length, 1);
  // AC7: stored diagnostics are relativised.
  assert.ok(
    !/\/data\/skott|192\.168\.|10\.\d+\.\d+\.\d+/.test(text),
    `no leaked host data: ${text.slice(0, 400)}`,
  );
});

test("AC2: a stored failure is NOT skipped on rerun (transient host failures retry to green)", async () => {
  const root = project();
  let calls = 0;
  const flaky = async () => {
    calls++;
    if (calls === 1)
      return {
        accepted: false,
        rows: [
          {
            source: "main.rt",
            kind: "rt" as const,
            unproved: null,
            proved: { ok: false, exitCode: 36, diagnostics: [] },
            verdict: "rejected" as const,
          },
        ],
      };
    return okCheck();
  };
  const first = seams(root, { bakeCheckFn: flaky });
  assert.equal(await main(["bake"], first.opts as never), 1);
  const second = seams(root, { bakeCheckFn: flaky });
  assert.equal(await main(["bake"], second.opts as never), 0);
  assert.equal(calls, 2, "failed proof rebakes instead of skipping");
  const proof = BakedProofSchema.parse(
    JSON.parse(readFileSync(join(root, "proofs/twice.json"), "utf8")) as unknown,
  );
  assert.ok(proof.ticks.every((t) => t.status === "proved"));
});

test("AC8: computeTicks — mapped diagnostic fails only its line; stray audit finding fails all; blank gen span fails", () => {
  const links: ContractLink[] = [
    {
      id: "l1",
      kind: "requires",
      srcSpan: { startLine: 2, startCol: 3, endLine: 2, endCol: 20 },
      genSpan: { startLine: 3, startCol: 5, endLine: 3, endCol: 22 },
    },
    {
      id: "l2",
      kind: "ensures",
      srcSpan: { startLine: 3, startCol: 3, endLine: 3, endCol: 30 },
      genSpan: { startLine: 4, startCol: 5, endLine: 4, endCol: 32 },
    },
  ];
  const sourceText = "fn f()\n  requires x > 0;\n  ensures result == x;\n";
  const rtText = "a\nb\n    requires { x > 0 }\n    ensures { result = x }\n";
  const diag: Diagnostic = {
    schemaVersion: 1,
    id: "d",
    severity: "warning",
    phase: "proof",
    code: "X",
    message: "m",
    file: "f.skott",
    span: { startLine: 2, startCol: 3, endLine: 2, endCol: 10 },
    origin: "skott",
    raw: "m",
    compiler: { repo: "r", rev: "x" },
  };
  const mapped = computeTicks({
    links,
    sourceText,
    rtText,
    checkExit: 0,
    diagnostics: [diag],
    auditFindings: [],
  });
  assert.deepEqual(
    mapped.map((t) => t.status),
    ["failed", "proved"],
    "mapped diagnostic fails only its line",
  );
  const stray = computeTicks({
    links,
    sourceText,
    rtText,
    checkExit: 0,
    diagnostics: [],
    auditFindings: [
      {
        kind: "axiom",
        file: "f.skott",
        span: { startLine: 9, startCol: 1, endLine: 9, endCol: 6 },
      },
    ],
  });
  assert.ok(
    stray.every((t) => t.status === "failed"),
    "stray audit finding (no contract overlap) fails all",
  );
  const blankGen = computeTicks({
    links,
    sourceText,
    rtText: "\n\n\n\n",
    checkExit: 0,
    diagnostics: [],
    auditFindings: [],
  });
  assert.ok(
    blankGen.every((t) => t.status === "failed"),
    "missing generated span fails",
  );
});

test("AC8: an audit cheat marker in the sample (rt escape axiom) leaves 0 green ticks", async () => {
  const root = project();
  writeFileSync(join(root, "site/src/data/samples/twice.skott"), `${TWICE}\nrt { axiom cheat }\n`);
  const { opts } = seams(root, { bakeCheckFn: okCheck });
  const code = await main(["bake"], opts as never);
  // Bake itself succeeds in writing the proof; ticks must not be green.
  const proof = BakedProofSchema.parse(
    JSON.parse(readFileSync(join(root, "proofs/twice.json"), "utf8")) as unknown,
  );
  assert.ok(code === 1, `exit reflects failed ticks (got ${code})`);
  assert.equal(proof.audit.clean, false);
  assert.equal(proof.ticks.filter((t) => t.status === "proved").length, 0);
});

test("bake: --unsafe-no-sandbox is refused audited exit 4 and writes nothing", async () => {
  const root = project();
  const { opts } = seams(root, { bakeCheckFn: okCheck });
  assert.equal(await main(["bake", "--unsafe-no-sandbox"], opts as never), 4);
  assert.equal(existsSync(join(root, "proofs")), false);
});

test("bake --remote: dispatches a typed bake job and pulls proofs back even when the bake exits 1", async () => {
  const root = project();
  let dispatched: Record<string, unknown> | null = null;
  let pulled: string[] = [];
  const { opts } = seams(root, {
    remoteSession: async (o: Record<string, unknown>) => {
      dispatched = o;
      return 1;
    },
    bakePullProofs: async (host: string, dir: string) => {
      pulled = [host, dir];
      return { exitCode: 0 };
    },
  });
  const code = await main(["bake", "--remote", "skott@192.168.1.40"], opts as never);
  assert.equal(code, 1);
  assert.equal(dispatched?.command, "bake");
  assert.equal(dispatched?.mode, "proved");
  assert.equal(pulled[0], "skott@192.168.1.40");
  assert.ok(String(pulled[1]).includes("proofs") === false, "pull takes the session dir");
});

test("enumeration: bake= fences are found; duplicate ids fail; relativise strips host data", () => {
  const root = project();
  mkdirSync(join(root, "site/src/content/docs"), { recursive: true });
  writeFileSync(
    join(root, "site/src/content/docs/x.md"),
    "# X\n\n```skott bake=demo\nfn f()\n```\n\n```skott\nfn untagged()\n```\n",
  );
  const samples = enumerateBakeSamples(root, []);
  assert.deepEqual(samples.map((s) => s.id).sort(), ["demo", "twice"]);
  const fence = samples.find((s) => s.id === "demo");
  assert.ok(
    fence?.aux.some((a) => a.path === "proofs/Lib.antt"),
    "fence samples carry the shared samples aux (auto-tactic file)",
  );
  writeFileSync(join(root, "site/src/content/docs/y.md"), "```skott bake=demo\nfn g()\n```\n");
  assert.throws(() => enumerateBakeSamples(root, []), /duplicate bake sample id "demo"/);
  const rel = relativiseText(
    "at /data/skott-run/01MAAZD9BN2B3898696092870D/x.rt by skott@192.168.1.40",
    root,
  );
  assert.ok(!/\/data\/skott|192\.168\.|skott@/.test(rel), `relativised: ${rel}`);
});
