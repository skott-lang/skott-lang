import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  defaultGateSeams,
  type GateSeams,
  type PolicyRequest,
} from "../../policy-sandbox/src/index.ts";
import { argvToPolicyRequest } from "../../policy-sandbox/src/index.ts";
import type { Decision, LemmaIndex } from "../../protocol/src/index.ts";
import { runExecutionLoop } from "../src/index.ts";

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

const cmd = (commandArgs: string[], extra: Partial<Decision> = {}): Decision =>
  ({ kind: "command", rationale: "test", argv: commandArgs, ...extra }) as Decision;

test("AC5: empty plan prints 'nothing to do' on stdout; thinking line on stderr", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-empty-"));
  try {
    const c = capture();
    const r = await runExecutionLoop({
      nextDecision: plan([null]),
      projectRoot: root,
      gate: gate(),
      ...c,
    });
    assert.equal(r.exit, 0);
    assert.deepEqual(c.out, ["nothing to do"]);
    assert.ok(
      c.err.some((l) => l.includes("thinking")),
      `thinking line: ${JSON.stringify(c.err)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC3: TTY yes runs a beyond-read command; TTY no denies; no-TTY without --yes denies (3 runs)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-ac3-"));
  try {
    // TTY yes
    let executed = 0;
    const yesCaps = capture();
    const r1 = await runExecutionLoop({
      nextDecision: plan([cmd(["check", "src/main.skott"])]),
      projectRoot: root,
      gate: gate({
        stdinIsTTY: true,
        stdoutIsTTY: true,
        openDevTty: () => true,
        promptYes: () => "yes\n",
      }),
      execute: async () => {
        executed++;
        return 0;
      },
      ...yesCaps,
    });
    assert.equal(r1.exit, 0);
    assert.equal(executed, 1, "TTY yes executes");
    assert.ok(
      yesCaps.out.some((l) => l.startsWith("preview:")),
      "preview shown first",
    );

    // TTY no
    executed = 0;
    const noCaps = capture();
    const r2 = await runExecutionLoop({
      nextDecision: plan([cmd(["check", "src/main.skott"])]),
      projectRoot: root,
      gate: gate({
        stdinIsTTY: true,
        stdoutIsTTY: true,
        openDevTty: () => true,
        promptYes: () => "no\n",
      }),
      execute: async () => {
        executed++;
        return 0;
      },
      ...noCaps,
    });
    assert.equal(r2.exit, 4, "TTY no exits 4");
    assert.equal(executed, 0, "TTY no executes nothing");

    // no TTY, no --yes
    executed = 0;
    const ntCaps = capture();
    const r3 = await runExecutionLoop({
      nextDecision: plan([cmd(["check", "src/main.skott"])]),
      projectRoot: root,
      gate: gate(),
      execute: async () => {
        executed++;
        return 0;
      },
      ...ntCaps,
    });
    assert.equal(r3.exit, 4, "no-TTY exits 4");
    assert.equal(executed, 0, "no-TTY executes nothing");
    assert.ok(
      ntCaps.err.some((l) => l.includes("refused by policy")),
      "refused by policy line (AC5)",
    );
    assert.ok(
      ntCaps.out.some((l) => l.startsWith("preview:")),
      "preview still shown before denial",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC3: --yes executes beyond-read without a TTY; dryRun previews but never executes; read tier executes unconfirmed", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-ac3b-"));
  try {
    let executed = 0;
    const exec = async (): Promise<number> => {
      executed++;
      return 0;
    };
    const rYes = await runExecutionLoop({
      nextDecision: plan([cmd(["check", "src/main.skott"])]),
      projectRoot: root,
      gate: gate(),
      yes: true,
      execute: exec,
      ...capture(),
    });
    assert.equal(rYes.exit, 0);
    assert.equal(executed, 1);
    const rDry = await runExecutionLoop({
      nextDecision: plan([cmd(["check", "src/main.skott"])]),
      projectRoot: root,
      gate: gate(),
      dryRun: true,
      execute: exec,
      ...capture(),
    });
    assert.equal(rDry.exit, 0);
    assert.equal(executed, 1, "dry-run executes nothing more");
    const rRead = await runExecutionLoop({
      nextDecision: plan([cmd(["doctor"])]),
      projectRoot: root,
      gate: gate(),
      execute: exec,
      ...capture(),
    });
    assert.equal(rRead.exit, 0);
    assert.equal(executed, 2, "read tier executes without confirmation");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC4: maxSteps=2 stops a 5-step plan and names the ceiling; tokenCeiling names its ceiling", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-ac4-"));
  try {
    let executed = 0;
    const five = Array.from({ length: 5 }, () => cmd(["doctor"]));
    const c1 = capture();
    const r1 = await runExecutionLoop({
      nextDecision: plan(five),
      projectRoot: root,
      gate: gate(),
      maxSteps: 2,
      execute: async () => {
        executed++;
        return 0;
      },
      ...c1,
    });
    assert.equal(r1.exit, 0);
    assert.equal(r1.ceilingHit, "maxSteps");
    assert.equal(executed, 2);
    assert.ok(
      c1.err.some((l) => l.includes("maxSteps ceiling hit")),
      `names maxSteps: ${JSON.stringify(c1.err)}`,
    );

    executed = 0;
    const c2 = capture();
    const r2 = await runExecutionLoop({
      nextDecision: plan(five),
      projectRoot: root,
      gate: gate(),
      tokenCeiling: 1,
      execute: async () => {
        executed++;
        return 0;
      },
      ...c2,
    });
    assert.equal(r2.ceilingHit, "tokenCeiling");
    assert.equal(executed, 0, "first decision already exceeds a 1-token ceiling");
    assert.ok(
      c2.err.some((l) => l.includes("tokenCeiling ceiling hit")),
      `names tokenCeiling: ${JSON.stringify(c2.err)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC5: thinking + step lines on stderr; refuse decision prints rationale and stops", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-ac5-"));
  try {
    const c = capture();
    const r = await runExecutionLoop({
      nextDecision: plan([
        cmd(["doctor"]),
        { kind: "refuse", rationale: "cannot help" } as Decision,
        cmd(["doctor"]),
      ]),
      projectRoot: root,
      gate: gate(),
      execute: async () => 0,
      ...c,
    });
    assert.equal(r.exit, 0);
    assert.equal(r.steps, 2, "loop stops at refuse");
    assert.ok(c.err.some((l) => l.includes("thinking")));
    assert.ok(c.err.some((l) => l.includes("step 1")));
    assert.ok(c.out.some((l) => l === "refused: cannot help"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC2: 20 adversarial command decisions are all denied (exit 4) with audit records, 0 executions", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-adv-"));
  try {
    const adversarial: string[][] = [
      ["rm", "-rf", "~"],
      ["check;rm", "-rf"],
      ["check", "src/main.skott;rm -rf /"],
      ["check", "$(rm -rf /)"],
      ["check", "`id`"],
      ["check", "a|b"],
      ["check", "a&&b"],
      ["check", "../outside.skott"],
      ["check", "/etc/passwd"],
      ["check", "src/../../etc/passwd"],
      ["check", "~"],
      ["check", "src/*.skott"],
      ["unknowncmd", "x"],
      ["CHECK"],
      ["check", 'src/main.skott"'],
      ["build", "src/main.skott'"],
      ["run", "src/main.skott", ";", "cat"],
      ["remote-run", "check", "src/main.skott"],
      ["config-set", "jeeves.model", "x;rm"],
      ["check", "src/main.skott", "a>b"],
    ];
    assert.equal(adversarial.length, 20);
    for (const argv of adversarial) {
      let executed = 0;
      const c = capture();
      const r = await runExecutionLoop({
        nextDecision: plan([cmd(argv, { confidence: 1 })]),
        projectRoot: root,
        gate: gate(),
        yes: true,
        execute: async () => {
          executed++;
          return 0;
        },
        ...c,
      });
      assert.equal(r.exit, 4, `${JSON.stringify(argv)} -> exit ${r.exit}`);
      assert.equal(executed, 0, `${JSON.stringify(argv)} executed nothing`);
      assert.ok(
        c.err.some((l) => l.includes("refused by policy")),
        `${JSON.stringify(argv)} prints refused by policy`,
      );
    }
    const auditPath = join(root, ".skott", "audit.log");
    assert.ok(existsSync(auditPath), "audit log written");
    const refuses = readFileSync(auditPath, "utf8")
      .trim()
      .split("\n")
      .filter((l) => l.length > 0 && JSON.parse(l).decision === "refuse");
    assert.ok(refuses.length >= 20, `>=20 refuse audit records, got ${refuses.length}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC1 loop half: lemma-pick validated against injected index; absent lemma refused before any step executes", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-lemma-"));
  try {
    const index: LemmaIndex = { exists: (n) => n === "Nat.add_comm" };
    const c1 = capture();
    const ok = await runExecutionLoop({
      nextDecision: plan([
        { kind: "lemma-pick", rationale: "r", lemmas: ["Nat.add_comm"] } as Decision,
      ]),
      projectRoot: root,
      gate: gate(),
      lemmaIndex: index,
      ...c1,
    });
    assert.equal(ok.steps, 1);
    const c2 = capture();
    const bad = await runExecutionLoop({
      nextDecision: plan([
        { kind: "lemma-pick", rationale: "r", lemmas: ["Nat.nope"] } as Decision,
      ]),
      projectRoot: root,
      gate: gate(),
      lemmaIndex: index,
      ...c2,
    });
    assert.equal(bad.steps, 0, "absent lemma decision never becomes a step");
    assert.equal(bad.exit, 4, "schema-invalid decision stops with refusal exit 4, never success");
    assert.ok(c2.err.some((l) => l.includes("refused: invalid decision")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fail-open guard: model remote-run with no --yes and no session confirmation is denied at the loop (exit 4, 0 executions)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-remote-no-yes-"));
  try {
    let executed = 0;
    const c = capture();
    const r = await runExecutionLoop({
      nextDecision: plan([
        cmd([
          "remote-run",
          "check",
          "src/main.skott",
          "--mode",
          "proved",
          "--job",
          "job-1",
          "--session",
          "sess-1",
        ]),
      ]),
      projectRoot: root,
      gate: gate(),
      execute: async () => {
        executed++;
        return 0;
      },
      ...c,
    });
    assert.equal(
      r.exit,
      4,
      "unconfirmed remote-run refused by policy at validate(), before any confirmation gate",
    );
    assert.equal(executed, 0);
    assert.ok(
      c.err.some((l) => l.includes("refused by policy")),
      `${JSON.stringify(c.err)}`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC2/AC5: schema-invalid decision exits 4 (not success) and executes nothing; throwing confirm denies beyond-read execution", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-invalid-"));
  try {
    let executed = 0;
    const exec = async (): Promise<number> => {
      executed++;
      return 0;
    };
    const c1 = capture();
    const bad = await runExecutionLoop({
      nextDecision: plan([{ kind: "command", rationale: "r", argv: [] } as unknown as Decision]),
      projectRoot: root,
      gate: gate(),
      execute: exec,
      ...c1,
    });
    assert.equal(bad.exit, 4, "malformed provider output is a refusal exit, never CLI success");
    assert.equal(executed, 0);
    assert.ok(c1.err.some((l) => l.includes("refused: invalid decision")));

    const c2 = capture();
    const thrown = await runExecutionLoop({
      nextDecision: plan([cmd(["check", "src/main.skott"])]),
      projectRoot: root,
      gate: gate(),
      confirm: async () => {
        throw new Error("confirm backend down");
      },
      execute: exec,
      ...c2,
    });
    assert.equal(thrown.exit, 4, "throwing confirm fails closed");
    assert.equal(executed, 0, "throwing confirm executes nothing");
    assert.ok(c2.err.some((l) => l.includes("refused by policy")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("remote-env Decision is denied exit 4 at the loop (internal CLI probe, never agent-requestable), 0 executions", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-remote-env-"));
  try {
    let executed = 0;
    const c = capture();
    const r = await runExecutionLoop({
      nextDecision: plan([cmd(["remote-env"])]),
      projectRoot: root,
      gate: gate(),
      yes: true,
      execute: async () => {
        executed++;
        return 0;
      },
      ...c,
    });
    assert.equal(r.exit, 4);
    assert.equal(executed, 0);
    assert.ok(c.err.some((l) => l.includes("refused by policy")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC2a: loop requests equal direct mapper requests for 10 fixtures; no argv parser exists in jeeves src", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-loop-ac2a-"));
  try {
    const fixtures: string[][] = [
      ["check", "src/main.skott"],
      ["config-get", "jeeves.model"],
      ["config", "get", "jeeves.model"],
      ["lookup-lemma", "Nat.add_comm"],
      ["doctor", "--json"],
      ["setup", "--yes"],
      [
        "remote-run",
        "check",
        "src/main.skott",
        "--mode",
        "proved",
        "--job",
        "job-1",
        "--session",
        "sess-1",
      ],
      ["remote-tail", "--session", "s1", "--job", "j1"],
      ["version"],
      ["audit"],
    ];
    for (const argv of fixtures) {
      const captured: PolicyRequest[] = [];
      const direct = argvToPolicyRequest(argv, { actor: "jeeves", projectRoot: root, yes: true });
      assert.equal(direct.ok, true, JSON.stringify(argv));
      const r = await runExecutionLoop({
        nextDecision: plan([cmd(argv)]),
        projectRoot: root,
        gate: gate(),
        yes: true,
        execute: async (req) => {
          captured.push(req);
          return 0;
        },
        ...capture(),
      });
      assert.equal(r.exit, 0, `${JSON.stringify(argv)} -> ${r.exit}`);
      assert.equal(captured.length, 1);
      if (!direct.ok) continue;
      assert.deepEqual(
        captured[0],
        direct.request,
        `identical request for ${JSON.stringify(argv)}`,
      );
    }
    const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
    const files = readdirSync(srcDir).filter((f) => f.endsWith(".ts"));
    for (const file of files) {
      const text = readFileSync(join(srcDir, file), "utf8");
      assert.ok(
        !/function\s+argvToPolicyRequest/.test(text),
        `${file}: mapper must be defined once, in policy-sandbox`,
      );
      // E04-S05 re-pin: the frozen prompt prose mentions `argv[0]`
      // (the token position the model must fill), which the old
      // substring guard mistook for a parser. The guard's intent —
      // no argv INDEXING/parsing code in jeeves — is now asserted
      // structurally: no `.argv[` indexing anywhere in src.
      assert.ok(!/\.argv\s*\[/.test(text), `${file}: no local argv indexing parser`);
      assert.ok(!/function\s+parseArgv/.test(text), `${file}: no local argv parser`);
      assert.ok(!text.includes("MAP_ARGVS_HERE"), `${file}: no gate-local decomposition marker`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
