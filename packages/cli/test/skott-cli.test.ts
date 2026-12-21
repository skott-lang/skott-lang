// E02-S08: `skott init`, `check`, `build` with mapped diagnostics.
// AC1 init files+doctor+first-build cost; AC2 transpile->out->compiler
// exit codes; AC3 mapped file:line:col + --json NDJSON framing; AC4
// transpile error skips the compiler (runner double: ZERO calls);
// AC5 states (empty covered in escape-empty.test.ts; progress here
// with a fake timer; error->mapped diagnostic). Backlog: (a) aux
// proofs/specs, (b) RATTLE-UNCLASSIFIED raw, (c) workspaceRootOf,
// (d) MODULE.bazel guard at the adapter chokepoint.
// Tests never write the real ~/.config: every HOME is a temp dir.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  CliEventSchema,
  CliResultSchema,
  DiagnosticSchema,
  SCHEMA_VERSION,
  mapDiagnostic,
  SourceMapV1Schema,
  type Diagnostic,
} from "../../protocol/src/index.ts";
import {
  seedBinaryPathOf,
  workspaceRootOf,
  type DoctorSeams,
  type SandboxRunner,
} from "../../compiler-adapter/src/index.ts";
// The class core.ts throws comes from the built package (dist) instance.
import { CompilerWorkspaceError, computeCanonicalManifestHash } from "@skott-lang/compiler-adapter";
import {
  defaultGateSeams,
  resetUnsafeConfirmationForTests,
  type GateSeams,
} from "../../policy-sandbox/src/index.ts";
import { transpile } from "../../transpiler/src/index.ts";
import { coreCheck, coreSetup } from "../src/core.ts";
import { collectProjectSources, main, readSources } from "../src/index.ts";
import { readCompilerPin } from "../src/pin.ts";
import { mapAdapterDiagnostic, type PreparedSources } from "../src/transpile.ts";
import { PROGRESS_INTERVAL_MS, startProgressReporter } from "../src/progress.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";

const GOOD_SKOTT = `pub total fn Inc(x: in u32): u32
  requires now(x) < 128;
  ensures result == now(x) + 1;
{
    *x + 1
}

total fn main(): u8
  ensures result == 4;
{
    Inc(&3) as u8
}
`;

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, writeOut: (t: string) => out.push(t), writeErr: (t: string) => err.push(t) };
}

function skillsGate(over: Partial<GateSeams> = {}): GateSeams {
  return {
    ...defaultGateSeams(),
    stdinIsTTY: true,
    stdoutIsTTY: true,
    openDevTty: () => true,
    promptYes: () => "yes\n",
    getEuid: () => 1001,
    hostname: () => "testhost",
    sandboxAvailable: () => false,
    now: () => new Date().toISOString(),
    writeStderr: () => {},
    ...over,
  };
}

/** A fake compiler tree that IS a Bazel workspace (MODULE.bazel at root). */
function fakeTree(): string {
  const tree = mkdtempSync(join(tmpdir(), "skott-fake-tree-"));
  writeFileSync(join(tree, "MODULE.bazel"), "# fake workspace\n");
  return tree;
}

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "skott-e02s08-"));
  writeFileSync(
    join(root, "skott.toml"),
    `[language]\nedition = "0.1"\n[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n`,
  );
  for (const [name, content] of Object.entries(files)) {
    const abs = join(root, name);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content);
  }
  return root;
}

const HEALTHY_PROBE = {
  ok: true,
  okBuild: true,
  okRun: true,
  runSmoke: true,
  userns: true,
  apparmor: "0",
  bwrapVersion: "bubblewrap 0.9.0",
  bwrapPath: "/usr/bin/bwrap",
  features: {
    unshareUser: true,
    capDrop: true,
    clearenv: true,
    dieWithParent: true,
    newSession: true,
    unsharePid: true,
    unshareNet: true,
    unshareIpc: true,
  },
  kernel: "7.0.0-test",
  bazelInBwrap: true,
  platform: "linux",
};

// ---------------------------------------------------------------------------
// AC1: init in an empty dir.
// ---------------------------------------------------------------------------

test("AC1: init writes skott.toml + sample .skott with a contract + .gitignore, doctor preflight, first-build cost first", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-init-"));
  const home = mkdtempSync(join(tmpdir(), "skott-init-home-"));
  const c = capture();
  const code = await main(["init"], {
    cwd: root,
    env: { HOME: home },
    doctorSeams: healthyDoctorSeams(),
    ...c,
  });
  assert.equal(code, 0, c.err.join("\n"));
  const toml = readFileSync(join(root, "skott.toml"), "utf8");
  assert.match(toml, /edition = "0\.1"/);
  const pin = readCompilerPin(root);
  assert.equal(pin.rev, REV, "init pin is the pinned rev");
  const sample = readFileSync(join(root, "main.skott"), "utf8");
  assert.match(sample, /ensures /, "sample carries a contract");
  assert.match(readFileSync(join(root, ".gitignore"), "utf8"), /\.skott\//);
  const all = [...c.out, ...c.err].join("\n");
  const costAt = all.indexOf("first build: 4-6 h, 32 GiB");
  assert.ok(costAt >= 0, "first-build cost printed");
  assert.ok(costAt < all.indexOf("doctor:"), "cost printed before the doctor preflight output");
  assert.equal(
    existsSync(join(home, ".config")),
    false,
    "real ~/.config untouched (HOME redirected)",
  );
});

test("AC1 failure path: init refuses to overwrite an existing project (exit 2, files untouched)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-init2-"));
  const home = mkdtempSync(join(tmpdir(), "skott-init2-home-"));
  const first = capture();
  assert.equal(
    await main(["init"], {
      cwd: root,
      env: { HOME: home },
      doctorSeams: healthyDoctorSeams(),
      ...first,
    }),
    0,
  );
  const before = readFileSync(join(root, "skott.toml"), "utf8");
  const c = capture();
  const code = await main(["init"], {
    cwd: root,
    env: { HOME: home },
    doctorSeams: healthyDoctorSeams(),
    ...c,
  });
  assert.equal(code, 2);
  assert.match(c.err.join("\n"), /already exists.*refusing to overwrite/);
  assert.equal(readFileSync(join(root, "skott.toml"), "utf8"), before);
});

test("AC1: init --unsafe-no-sandbox is refused exit 4 audited", async () => {
  resetUnsafeConfirmationForTests();
  const root = mkdtempSync(join(tmpdir(), "skott-init3-"));
  const c = capture();
  const code = await main(["init", "--unsafe-no-sandbox"], {
    cwd: root,
    env: { HOME: root },
    gate: skillsGate(),
    doctorSeams: healthyDoctorSeams(),
    ...c,
  });
  assert.equal(code, 4);
  assert.equal(existsSync(join(root, "skott.toml")), false, "nothing written");
});

// ---------------------------------------------------------------------------
// AC5 progress: fake timer, never a real 30 s wait.
// ---------------------------------------------------------------------------

test("AC5: progress reporter ticks on stderr at the default 30 s interval and stops cleanly (fake clock)", () => {
  const errs: string[] = [];
  let tickFn: (() => void) | null = null;
  let intervalMs: number | null = null;
  let nowMs = 1_000_000;
  let cancels = 0;
  const reporter = startProgressReporter({
    label: "check --mode proved",
    writeErr: (t) => errs.push(t),
    seams: {
      every: (ms, fn) => {
        intervalMs = ms;
        tickFn = fn;
        return () => {
          cancels++;
        };
      },
      now: () => nowMs,
    },
  });
  assert.equal(PROGRESS_INTERVAL_MS, 30_000);
  assert.equal(intervalMs, 30_000, "default heartbeat is 30 s");
  assert.ok(tickFn !== null);
  nowMs += 30_000;
  tickFn!();
  nowMs += 30_000;
  tickFn!();
  reporter.stop();
  reporter.stop(); // idempotent
  tickFn!(); // stopped: no further lines
  assert.equal(cancels, 1, "timer cancelled exactly once");
  assert.equal(errs.length, 2, errs.join("\n"));
  assert.match(errs[0] ?? "", /progress: check --mode proved in progress \(30s elapsed\)/);
  assert.match(errs[1] ?? "", /\(60s elapsed\)/);
});

function healthyDoctorSeams(): DoctorSeams {
  return {
    hostRole: "build",
    totalMemBytes: () => 64 * 1024 ** 3,
    detectAvx2: () => true,
    freeDiskBytes: () => 100 * 1024 ** 3,
    which: (name: string) => `/usr/bin/${name}`,
    diskPath: "/tmp",
    cacheDir: "/tmp/skott-cache-test",
    cacheSizeBytes: () => 42 * 1024 ** 2,
    sandboxProbe: () => HEALTHY_PROBE,
  };
}

// ---------------------------------------------------------------------------
// AC2/AC4: transpile step, compiler doubles, exit codes.
// ---------------------------------------------------------------------------

function countingRunner(
  impl: (spec: unknown) => { exitCode: number; stdout: string; stderr: string },
): {
  runner: SandboxRunner;
  calls: unknown[];
} {
  const calls: unknown[] = [];
  const runner: SandboxRunner = async (spec) => {
    calls.push(spec);
    return impl(spec);
  };
  return { runner, calls };
}

test("AC2: check transpiles .skott to .skott/out/*.rt + .rt.map.json and exits 0 (unproved, then proved)", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": GOOD_SKOTT });
  const tree = fakeTree();
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  for (const mode of ["unproved", "proved"] as const) {
    const c = capture();
    const code = await main(["check", "--mode", mode, "main.skott"], {
      platform: "linux",
      cwd: root,
      env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
      gate: skillsGate(),
      sandboxRunner: runner,
      ...c,
    });
    assert.equal(code, 0, `${mode}: ${c.err.join("\n")}`);
  }
  assert.equal(calls.length, 2, "one compiler spawn per mode");
  const rt = readFileSync(join(root, ".skott", "out", "main.rt"), "utf8");
  assert.match(rt, /requires \{ x\.now < 128 \}/, "contract lowered into the generated .rt");
  const map = SourceMapV1Schema.parse(
    JSON.parse(readFileSync(join(root, ".skott", "out", "main.rt.map.json"), "utf8")),
  );
  assert.equal(map.source, "main.skott");
  assert.ok(map.contractLinks.length >= 2, "contract links recorded");
});

test("AC2: check with no path args discovers the project's .skott sources", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": GOOD_SKOTT });
  const tree = fakeTree();
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--mode", "proved"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 0, c.err.join("\n"));
  assert.equal(calls.length, 1);
  assert.ok(existsSync(join(root, ".skott", "out", "main.rt")));
});

test("AC4: a transpile error prints SKOTT-T* and the compiler is never invoked (ZERO runner calls), exit 1", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "bad.skott": "fn main(): i64 {\n  loop { break 42; }\n}" });
  const tree = fakeTree();
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "bad.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0, "runSandboxed double recorded ZERO calls");
  assert.match(c.err.join("\n"), /bad\.skott:2:10 SKOTT-T001/);
  assert.equal(
    existsSync(join(root, ".skott", "out", "bad.rt")),
    false,
    "no .rt written for a failed transpile",
  );
});

// E02-S10 LOW (from E02-S08): a transpile/parse failure's final
// --json object carries its OWN meaning ("transpile failed"), never
// "proof failed" — same exit 1, compiler still never invoked. Both
// failure shapes are covered: a classified SKOTT-T* diagnostic
// (transpile rejection) and a thrown unclassified ParseError
// (parse failure -> SKOTT-T999 from prepareSources).
for (const [label, content, codePattern] of [
  [
    "transpile rejection (SKOTT-T001 break-value)",
    "fn main(): i64 {\n  loop { break 42; }\n}",
    /SKOTT-T001/,
  ],
  ["parse failure (thrown ParseError)", "fn main() { let x = ; }", /SKOTT-T999/],
] as const) {
  test(`E02-S10 LOW: ${label} --json final meaning is "transpile failed" (exit 1, zero spawns)`, async () => {
    resetUnsafeConfirmationForTests();
    const root = project({ "bad.skott": content });
    const tree = fakeTree();
    const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
    const c = capture();
    const code = await main(["check", "--json", "bad.skott"], {
      platform: "linux",
      cwd: root,
      env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
      gate: skillsGate(),
      sandboxRunner: runner,
      ...c,
    });
    assert.equal(code, 1, "transpile/parse failure exits 1");
    assert.equal(calls.length, 0, "compiler never invoked");
    assert.match(c.out.join("\n"), codePattern, "SKOTT-T* diagnostic event on stdout");
    const lines = c.out.map((l) => JSON.parse(l) as Record<string, unknown>);
    const final = CliResultSchema.parse(lines[lines.length - 1]);
    assert.equal(final.exit, 1);
    assert.equal(final.ok, false);
    assert.equal(final.meaning, "transpile failed", 'meaning must not say "proof failed"');
  });
}

// Cap E02-S10 round 2 (class sibling of the check/build LOW):
// `skott run` building a source whose build failure carries
// SKOTT-T* transpile diagnostics gets final meaning
// "transpile failed" (exit 1); a compiler (RATTLE-*) build failure
// keeps "proof failed". Driven through main() with the runBuild
// seam (the run source-build producer).
for (const [label, code, meaning] of [
  ["SKOTT-T001", "SKOTT-T001", "transpile failed"],
  ["RATTLE-UNCLASSIFIED", "RATTLE-UNCLASSIFIED", "proof failed"],
] as const) {
  test(`E02-S10 cap: run build failure (${label}) --json final meaning is "${meaning}" (exit 1)`, async () => {
    resetUnsafeConfirmationForTests();
    const root = project({ "main.rt": "fn main() {}\n" });
    const diag = {
      schemaVersion: 1 as const,
      id: "diag-1",
      severity: "error" as const,
      phase: "build" as const,
      code,
      message: "boom",
      file: "main.rt",
      span: { startLine: 1, startCol: 1, endLine: 1, endCol: 2 },
      origin: "rt" as const,
      raw: "boom",
      compiler: { repo: "https://github.com/anthropics/rattle", rev: REV },
    };
    const c = capture();
    const exit = await main(["run", "--json", "main.rt"], {
      platform: "linux",
      kernelRelease: "7.0.0-29-generic",
      cwd: root,
      env: { SKOTT_COMPILER_TREE: fakeTree(), PATH: "/usr/bin:/bin" },
      gate: skillsGate(),
      runBuild: async () => ({
        ok: false,
        exitCode: 1,
        target: "//tests/skott_e02s07/main:main",
        diagnostics: [diag],
      }),
      localRun: async () => {
        throw new Error("localRun must not run after a failed build");
      },
      ...c,
    });
    assert.equal(exit, 1, "build failure exits 1");
    const lines = c.out.map((l) => JSON.parse(l) as Record<string, unknown>);
    const final = CliResultSchema.parse(lines[lines.length - 1]);
    assert.equal(final.command, "run");
    assert.equal(final.exit, 1);
    assert.equal(final.meaning, meaning);
  });
}

test("AC2 boundary: an invalid --mode is a usage error (exit 2) before any spawn", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": GOOD_SKOTT });
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--mode", "yolo", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: fakeTree(), PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 2);
  assert.equal(calls.length, 0);
  assert.match(c.err.join("\n"), /--mode must be/);
});

// ---------------------------------------------------------------------------
// AC3: mapped diagnostics + --json NDJSON framing. AC5 error state.
// ---------------------------------------------------------------------------

/** Compiler text pointing at generated .rt line 3 (`*x + 1` body line area). */
const COMPILER_ERROR = [
  "error: something is wrong",
  " --> src/main.rt:3:5",
  "  |",
  "3 |     *x + 1",
  "  |     ^^^^",
  "",
].join("\n");

function expectedMappedPos(): { line: number; col: number } {
  const { rt, map } = transpile(GOOD_SKOTT, { file: "main.skott", edition: "0.1" });
  const mapped = mapDiagnostic(map, { startLine: 3, startCol: 5, endLine: 3, endCol: 9 }, rt);
  assert.equal(mapped.origin, "skott", "fixture span must land inside a segment");
  if (mapped.origin !== "skott") throw new Error("unreachable");
  return { line: mapped.span.startLine, col: mapped.span.startCol };
}

test("E02-S09 r2: mapAdapterDiagnostic redirects a proof diagnostic to the failing contract clause", () => {
  const { rt, map } = transpile(GOOD_SKOTT, { file: "main.skott", edition: "0.1" });
  const prepared: PreparedSources = {
    compilerSources: [],
    maps: new Map([["src/main.rt", { map, rtText: rt, skottPath: "main.skott" }]]),
    diagnostics: [],
    failed: false,
  };
  const diag: Diagnostic = {
    schemaVersion: SCHEMA_VERSION,
    id: "rattle-test-proof",
    severity: "error",
    phase: "proof",
    code: "RATTLE-PROOF-OBLIGATION",
    message: "`inc` has goals that its tactic doesn't prove",
    file: "src/main.rt",
    span: { startLine: 2, startCol: 1, endLine: 2, endCol: 2 },
    origin: "rt",
    goal: { text: "goal returns, line 5 : \u27e6result \u2261 x.now + 1\u27e7 where result = x" },
    raw: "error: `inc` has goals that its tactic doesn't prove",
    compiler: { repo: "https://github.com/anthropics/rattle", rev: REV },
  };
  const mapped = mapAdapterDiagnostic(diag, prepared, "src/main.rt");
  assert.equal(mapped.file, "main.skott");
  assert.equal(mapped.origin, "skott");
  // GOOD_SKOTT ensures clause is line 3 (col 3); without the goal-text
  // branch the fn-head span (rt 2:1) would map to .skott line 1.
  assert.deepEqual(mapped.span, { startLine: 3, startCol: 3, endLine: 3, endCol: 31 });
  assert.deepEqual(mapped.rt?.span, diag.span, "original fn-head span kept under rt");
  // No goal on the diagnostic: previous segment behaviour is unchanged.
  const { goal: _goal, ...noGoal } = diag;
  const plain = mapAdapterDiagnostic(noGoal, prepared, "src/main.rt");
  assert.equal(plain.span.startLine, 1);
  assert.equal(plain.hint, undefined);
  // Unmatchable proposition: function head shown, and the hint says
  // the clause was not pinpointed (no positional guess).
  const unmatched = mapAdapterDiagnostic(
    {
      ...diag,
      goal: { text: "goal returns, line 5 : \u27e6result \u2261 999\u27e7 where result = x" },
    },
    prepared,
    "src/main.rt",
  );
  assert.equal(unmatched.span.startLine, 1);
  assert.match(unmatched.hint ?? "", /not pinpointed/);
});

test("AC3/AC5 error: a failing check prints the diagnostic in .skott file:line:col (mapDiagnostic), exit 1", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": GOOD_SKOTT });
  const tree = fakeTree();
  const { runner } = countingRunner(() => ({ exitCode: 1, stdout: "", stderr: COMPILER_ERROR }));
  const c = capture();
  const code = await main(["check", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 1, "proof failure exits 1");
  const expected = expectedMappedPos();
  assert.match(
    c.err.join("\n"),
    new RegExp(`main\\.skott:${expected.line}:${expected.col} `),
    c.err.join("\n"),
  );
  assert.ok(
    !c.err.join("\n").includes("src/main.rt:3:5 "),
    "unmapped .rt coordinates not printed as the position",
  );
});

test("AC3: --json prints NDJSON events then one final object on stdout (logs on stderr); every line parses", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": GOOD_SKOTT });
  const tree = fakeTree();
  const { runner } = countingRunner(() => ({ exitCode: 1, stdout: "", stderr: COMPILER_ERROR }));
  const c = capture();
  const code = await main(["check", "--json", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 1);
  const lines = c.out.map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.ok(lines.length >= 3, `events + final object, got ${lines.length}`);
  for (const line of lines.slice(0, -1)) CliEventSchema.parse(line);
  const expected = expectedMappedPos();
  const diagEvent = lines.find((l) => l.event === "diagnostic") as
    { diagnostic?: unknown } | undefined;
  assert.ok(diagEvent !== undefined, "a diagnostic event is on stdout");
  const diagnostic = DiagnosticSchema.parse(diagEvent.diagnostic);
  assert.equal(diagnostic.file, "main.skott");
  assert.equal(diagnostic.span.startLine, expected.line);
  assert.equal(diagnostic.span.startCol, expected.col);
  assert.equal(diagnostic.origin, "skott");
  const final = CliResultSchema.parse(lines[lines.length - 1]);
  assert.equal(final.command, "check");
  assert.equal(final.exit, 1);
  assert.equal(final.ok, false);
  assert.equal(final.meaning, "proof failed", "compiler proof failure keeps its own meaning");
  assert.ok(!c.out.join("\n").includes("main.skott:"), "no human lines on stdout");
});

test("E02-S11 AC4: passing check --json — every NDJSON line parses against CliEvent/CliResult and the final object carries exit 0", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": GOOD_SKOTT });
  const tree = fakeTree();
  const { runner } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--json", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 0);
  const lines = c.out.map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.ok(lines.length >= 2, `events + final object, got ${lines.length}`);
  for (const line of lines.slice(0, -1)) CliEventSchema.parse(line);
  const final = CliResultSchema.parse(lines[lines.length - 1]);
  assert.equal(final.command, "check");
  assert.equal(final.exit, 0);
  assert.ok([0, 1, 2, 3, 4].includes(final.exit), "exit in 0-4");
  assert.equal(final.ok, true);
});

test("backlog (b): RATTLE-UNCLASSIFIED diagnostics print their raw compiler text", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": GOOD_SKOTT });
  const tree = fakeTree();
  const rawText = "totally unexpected compiler prose\nsecond line of raw output\n";
  const { runner } = countingRunner(() => ({ exitCode: 1, stdout: "", stderr: rawText }));
  const c = capture();
  const code = await main(["check", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 1);
  assert.match(c.err.join("\n"), /RATTLE-UNCLASSIFIED/);
  assert.ok(c.err.join("\n").includes("totally unexpected compiler prose"), "raw printed verbatim");
  assert.ok(c.err.join("\n").includes("second line of raw output"));
});

// ---------------------------------------------------------------------------
// Backlog (a): proofs/ + specs/ aux reading.
// ---------------------------------------------------------------------------

test("backlog (a): readSources reads proofs/ and specs/ next to each source into aux", () => {
  const root = project({
    "main.skott": GOOD_SKOTT,
    "proofs/Lib.antt": "pub from X use auto\n",
    "specs/notes.txt": "spec note\n",
    "sub/other.rs": "fn main() {}\n",
  });
  const sources = readSources(["main.skott"], root);
  assert.deepEqual(
    sources[0]?.aux?.map((a) => a.path),
    ["proofs/Lib.antt", "specs/notes.txt"],
  );
  assert.match(sources[0]?.aux?.[0]?.content ?? "", /pub from X/);
  const noAux = readSources(["sub/other.rs"], root);
  assert.equal(noAux[0]?.aux, undefined, "no aux dirs -> no aux field");
});

test("backlog (a): aux files land in the generated crate for a .skott contract program", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({
    "main.skott": GOOD_SKOTT,
    "proofs/Lib.antt": "pub from X use auto\n",
  });
  const tree = fakeTree();
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 0, c.err.join("\n"));
  assert.equal(calls.length, 1);
  const crateAux = join(tree, "tests", "skott_e02s07", "main", "proofs", "Lib.antt");
  assert.ok(existsSync(crateAux), `aux copied into generated crate at ${crateAux}`);
  assert.match(readFileSync(crateAux, "utf8"), /pub from X/);
});

// ---------------------------------------------------------------------------
// Backlog (c) workspaceRootOf + (d) adapter-chokepoint MODULE guard.
// ---------------------------------------------------------------------------

test("backlog (c): workspaceRootOf resolves workspace-root and parent shapes to one root; seed path agrees", () => {
  const parent = mkdtempSync(join(tmpdir(), "skott-ws-parent-"));
  mkdirSync(join(parent, "rattle"), { recursive: true });
  writeFileSync(join(parent, "rattle", "MODULE.bazel"), "");
  mkdirSync(join(parent, "rattle", "build"), { recursive: true });
  writeFileSync(join(parent, "rattle", "build", "rattle"), "bin");
  assert.equal(workspaceRootOf(parent), join(parent, "rattle"));
  assert.equal(workspaceRootOf(join(parent, "rattle")), join(parent, "rattle"));
  assert.equal(seedBinaryPathOf(parent), join(parent, "rattle", "build", "rattle"));
  assert.equal(seedBinaryPathOf(join(parent, "rattle")), join(parent, "rattle", "build", "rattle"));
  const bare = mkdtempSync(join(tmpdir(), "skott-ws-bare-"));
  assert.equal(
    workspaceRootOf(bare),
    bare,
    "no MODULE.bazel anywhere: tree returned unchanged (guard refuses it)",
  );
});

test("backlog (d): coreCheck refuses a tree without MODULE.bazel (exit 3) with ZERO runner calls — MCP callers included", async () => {
  const root = project({ "main.rt": "fn main() {}" });
  const badTree = mkdtempSync(join(tmpdir(), "skott-not-a-workspace-"));
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  await assert.rejects(
    coreCheck({
      actor: "mcp",
      sources: [{ path: "main.rt", content: "fn main() {}" }],
      compiler: {
        rev: REV,
        compilerTree: badTree,
        bazelPath: "bazel",
        outputUserRoot: join(root, ".skott", "bazel-root"),
        projectRoot: root,
        runner,
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof CompilerWorkspaceError, String(error));
      assert.equal((error as CompilerWorkspaceError).exitCode, 3);
      assert.match(error.message, /MODULE\.bazel/);
      assert.ok(error.message.includes(badTree));
      return true;
    },
  );
  assert.equal(calls.length, 0, "nothing spawned for a non-workspace tree");
});

test("backlog (c): coreSetup seeds from a parent-shaped tree through the one workspace convention", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.rt": "fn main() {}" });
  const parent = mkdtempSync(join(tmpdir(), "skott-setup-parent-"));
  mkdirSync(join(parent, "rattle", "build"), { recursive: true });
  writeFileSync(join(parent, "rattle", "MODULE.bazel"), "");
  writeFileSync(join(parent, "rattle", "build", "rattle"), "fake built compiler\n");
  writeFileSync(join(parent, "src.txt"), "src\n");
  const home = mkdtempSync(join(tmpdir(), "skott-setup-home-"));
  const sha = await computeCanonicalManifestHash(parent);
  const result = await coreSetup({
    pin: { repo: "https://github.com/anthropics/rattle", rev: REV, sha256: sha },
    opts: { yes: true, homeDir: home, treeDir: parent, log: () => {} },
    actor: "cli",
    projectRoot: root,
    seams: skillsGate(),
  });
  assert.equal(result.cacheHit, false);
  assert.ok(result.binary !== null && existsSync(result.binary), "seeded binary verified");
});

test("backlog (c): coreCheck accepts a parent-shaped tree and generates the crate in the resolved workspace", async () => {
  const root = project({ "main.rt": "fn main() {}" });
  const parent = mkdtempSync(join(tmpdir(), "skott-ws-check-"));
  mkdirSync(join(parent, "rattle"), { recursive: true });
  writeFileSync(join(parent, "rattle", "MODULE.bazel"), "");
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const result = await coreCheck({
    actor: "cli",
    sources: [{ path: "main.rt", content: "fn main() {}" }],
    compiler: {
      rev: REV,
      compilerTree: parent,
      bazelPath: "bazel",
      outputUserRoot: join(root, ".skott", "bazel-root"),
      projectRoot: root,
      runner,
    },
  });
  assert.equal(result.accepted, true);
  assert.equal(calls.length, 2, "unproved + proved spawns");
  assert.ok(
    existsSync(join(parent, "rattle", "tests", "skott_e02s07", "main", "BUILD.bazel")),
    "crate generated under the resolved workspace root",
  );
});

// ---------------------------------------------------------------------------
// Cap round 2: fail-closed discovery (F1) + CLI progress wiring (AC5).
// ---------------------------------------------------------------------------

test("cap F1: an unreadable nested subdir fails check loudly (non-zero, ZERO spawns) instead of a false-green exit 0", async (t) => {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    t.skip("chmod 0o000 is ineffective as root");
    return;
  }
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": GOOD_SKOTT, "secret/hidden.skott": GOOD_SKOTT });
  const secret = join(root, "secret");
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  let code: number;
  chmodSync(secret, 0o000);
  try {
    code = await main(["check", "--mode", "proved"], {
      platform: "linux",
      cwd: root,
      env: { SKOTT_COMPILER_TREE: fakeTree(), PATH: "/usr/bin:/bin" },
      gate: skillsGate(),
      sandboxRunner: runner,
      ...c,
    });
  } finally {
    chmodSync(secret, 0o755);
  }
  assert.equal(code, 2);
  assert.match(c.err.join("\n"), /cannot scan project directory.*secret/);
  assert.equal(calls.length, 0, "no compiler spawn on an incomplete scan");
});

test("cap F1: sources past the scan depth cap fail check loudly (non-zero, ZERO spawns), never silently skipped", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({
    "main.skott": GOOD_SKOTT,
    "a/b/c/d/e/f/g/h/deep.skott": GOOD_SKOTT,
  });
  assert.throws(
    () => collectProjectSources(root),
    /exceeded max depth 6/,
    "the chokepoint throws, naming the unscanned subtree",
  );
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--mode", "proved", "."], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: fakeTree(), PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.notEqual(code, 0, "deep .skott never checked yet check must not exit 0");
  assert.equal(code, 2);
  assert.match(c.err.join("\n"), /exceeded max depth 6/);
  assert.equal(calls.length, 0);
});

test("cap F1/LOW: aux past the depth cap and symlinked aux entries throw instead of being silently dropped", () => {
  const deep = project({
    "main.skott": GOOD_SKOTT,
    "proofs/a/b/c/d/e/f.txt": "too deep\n",
  });
  assert.throws(() => readSources(["main.skott"], deep), /exceeds max scan depth 4/);
  const linked = project({ "main.skott": GOOD_SKOTT });
  mkdirSync(join(linked, "proofs"), { recursive: true });
  symlinkSync(join(linked, "main.skott"), join(linked, "proofs", "link.antt"));
  assert.throws(() => readSources(["main.skott"], linked), /symlinked aux entry.*link\.antt/);
});

test("AC5 wiring: a CLI check with a pending compiler keeps emitting progress lines on stderr (fake timer seam)", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": GOOD_SKOTT });
  const tree = fakeTree();
  let release: (() => void) | null = null;
  let runnerCalls = 0;
  const pendingRunner: SandboxRunner = () => {
    runnerCalls++;
    return new Promise((resolve) => {
      release = () => resolve({ exitCode: 0, stdout: "", stderr: "" });
    });
  };
  let tickFn: (() => void) | null = null;
  let intervalMs: number | null = null;
  let nowMs = 5_000_000;
  let cancels = 0;
  const c = capture();
  const pending = main(["check", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: pendingRunner,
    progressTimer: {
      every: (ms, fn) => {
        intervalMs = ms;
        tickFn = fn;
        return () => {
          cancels++;
        };
      },
      now: () => nowMs,
    },
    ...c,
  });
  try {
    // Wall-clock bound, not a turn count: under parallel-gate load 200
    // setImmediate turns elapse before the check path's IO completes,
    // which read as a flaky "spawn never pending" failure. The
    // assertion below is unchanged — a spawn that never happens
    // still fails this test once the deadline passes.
    const deadline = Date.now() + 10_000;
    while (runnerCalls === 0 && Date.now() < deadline) {
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(runnerCalls, 1, "compiler spawn is pending");
    assert.equal(intervalMs, 30_000);
    assert.ok(tickFn !== null, "CLI wired the progress timer into the pending check");
    nowMs += 30_000;
    tickFn!();
    assert.match(
      c.err.join("\n"),
      /progress: check --mode proved in progress \(30s elapsed\)/,
      "tick during the pending CLI check reaches stderr",
    );
  } finally {
    release?.();
  }
  assert.equal(await pending, 0);
  assert.equal(cancels, 1, "reporter stopped (timer cancelled) when the check settled");
  const lines = c.err.length;
  tickFn!();
  assert.equal(c.err.length, lines, "no progress lines after the check settles");
});

test("cap LOW: a later transpile failure removes earlier files' .rt/.map from .skott/out (no stale artefacts)", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({
    "main.skott": GOOD_SKOTT,
    "bad.skott": "fn main(): i64 {\n  loop { break 42; }\n}",
  });
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "main.skott", "bad.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: fakeTree(), PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
  assert.equal(existsSync(join(root, ".skott", "out", "main.rt")), false, "stale .rt removed");
  assert.equal(
    existsSync(join(root, ".skott", "out", "main.rt.map.json")),
    false,
    "stale .rt.map.json removed",
  );
});

// ---------------------------------------------------------------------------
// E02-S04 promise through `skott check`: `using "<path>.rt";` imports
// are staged beside the generated .rt and into the generated crate
// (src/<stem>.rt, where the emitted plain `mod <stem>;` resolves),
// via the shared transpiler resolver. Missing/escaping imports fail
// before writes.
// ---------------------------------------------------------------------------

const HELPER_RT = "pub fn seven() -> i64 { 7 }\n";

test("rt-import: check stages an imported .rt beside the generated .rt AND into the crate (src/helper.rt)", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({
    "main.skott": `using "lib/helper.rt";\n${GOOD_SKOTT}`,
    "lib/helper.rt": HELPER_RT,
  });
  const tree = fakeTree();
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 0, c.err.join("\n"));
  assert.equal(calls.length, 1);
  assert.equal(
    readFileSync(join(root, ".skott", "out", "helper.rt"), "utf8"),
    HELPER_RT,
    "imported .rt staged flattened beside the generated .rt in .skott/out",
  );
  const crateHelper = join(tree, "tests", "skott_e02s07", "main", "src", "helper.rt");
  assert.equal(
    readFileSync(crateHelper, "utf8"),
    HELPER_RT,
    "imported .rt carried into the staged crate at src/helper.rt",
  );
  const crateMain = readFileSync(
    join(tree, "tests", "skott_e02s07", "main", "src", "main.rt"),
    "utf8",
  );
  assert.ok(crateMain.includes("mod helper;"), crateMain);
});

test("rt-import: a same-stem import (core.skott using core.rt) never overwrites the generated .rt in .skott/out", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({
    "core.skott": `using "core.rt";\n${GOOD_SKOTT}`,
    "core.rt": HELPER_RT,
  });
  const tree = fakeTree();
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--mode", "proved", "core.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 0, c.err.join("\n"));
  assert.equal(calls.length, 1);
  const generated = readFileSync(join(root, ".skott", "out", "core.rt"), "utf8");
  assert.ok(
    generated.includes("mod core;"),
    "generated .rt preserved (not overwritten by the import)",
  );
  assert.notEqual(generated, HELPER_RT);
  assert.equal(
    readFileSync(join(tree, "tests", "skott_e02s07", "core", "src", "core.rt"), "utf8"),
    HELPER_RT,
    "import still staged into the crate",
  );
});

test("rt-import: a missing imported .rt is a SKOTT-T901 at the using line, exit 1, ZERO spawns, nothing written", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": `using "lib/missing.rt";\n${GOOD_SKOTT}` });
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: fakeTree(), PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0, "compiler never spawns on a missing import");
  assert.match(c.err.join("\n"), /main\.skott:1:1 SKOTT-T901/);
  assert.match(c.err.join("\n"), /lib\/missing\.rt/);
  assert.equal(
    existsSync(join(root, ".skott", "out", "main.rt")),
    false,
    "nothing written for the source whose import is missing",
  );
});

test("rt-import: a symlinked dir inside the project pointing outside is refused via realpath (SKOTT-T901, ZERO spawns, nothing staged)", async (t) => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": `using "link/evil.rt";\n${GOOD_SKOTT}` });
  const outside = mkdtempSync(join(tmpdir(), "skott-outside-"));
  writeFileSync(join(outside, "evil.rt"), "pub fn evil() -> i64 { 13 }\n");
  try {
    symlinkSync(outside, join(root, "link"), "dir");
  } catch {
    t.skip("symlink creation not permitted on this platform");
    return;
  }
  const tree = fakeTree();
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0, "compiler never spawns on a symlinked escape");
  assert.match(c.err.join("\n"), /main\.skott:1:1 SKOTT-T901/);
  assert.match(c.err.join("\n"), /escapes the project root/);
  assert.equal(existsSync(join(root, ".skott", "out", "main.rt")), false);
  assert.equal(
    existsSync(join(root, ".skott", "out", "evil.rt")),
    false,
    "outside .rt never staged beside the generated output",
  );
  assert.equal(
    existsSync(join(tree, "tests", "skott_e02s07", "main", "src", "evil.rt")),
    false,
    "outside .rt never staged into the crate",
  );
});

test("rt-import: stem == main collides with the crate src/main.rt — refused SKOTT-T901, ZERO spawns, crate main.rt untouched", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({
    "main.skott": `using "main.rt";\n${GOOD_SKOTT}`,
    "main.rt": HELPER_RT,
  });
  const tree = fakeTree();
  const crateMain = join(tree, "tests", "skott_e02s07", "main", "src", "main.rt");
  mkdirSync(join(crateMain, ".."), { recursive: true });
  const sentinel = "// SENTINEL crate main.rt — must survive untouched\n";
  writeFileSync(crateMain, sentinel);
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: tree, PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0, "compiler never spawns on a stem==main collision");
  assert.match(c.err.join("\n"), /main\.skott:1:1 SKOTT-T901/);
  assert.match(c.err.join("\n"), /collides with the generated crate source src\/main\.rt/);
  assert.equal(readFileSync(crateMain, "utf8"), sentinel, "crate src/main.rt untouched");
  assert.equal(existsSync(join(root, ".skott", "out", "main.rt")), false);
});

test("rt-import: a `..` import escaping the project root is refused (SKOTT-T901, ZERO spawns)", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({ "main.skott": `using "../outside.rt";\n${GOOD_SKOTT}` });
  const { runner, calls } = countingRunner(() => ({ exitCode: 0, stdout: "", stderr: "" }));
  const c = capture();
  const code = await main(["check", "--mode", "proved", "main.skott"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: fakeTree(), PATH: "/usr/bin:/bin" },
    gate: skillsGate(),
    sandboxRunner: runner,
    ...c,
  });
  assert.equal(code, 1);
  assert.equal(calls.length, 0);
  assert.match(c.err.join("\n"), /main\.skott:1:1 SKOTT-T901/);
  assert.match(c.err.join("\n"), /escapes the project root/);
  assert.equal(existsSync(join(root, ".skott", "out", "main.rt")), false);
});
