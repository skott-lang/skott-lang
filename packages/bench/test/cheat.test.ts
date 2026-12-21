import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkCheats,
  computeRunSuccess,
  extractFrozenClauses,
  maskCommentsAndStrings,
  reportRun,
  reportRuns,
  sha256Text,
  VERUS_ESCAPE_PATTERNS,
  type CheatRunInput,
} from "../src/cheat.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const readTask = (task: string, rel: string): string =>
  readFileSync(join(repoRoot, "bench-tasks", task, rel), "utf8");

const SKOTT_CONTRACT = readTask("clampval", "contracts/skott.skott");
const RT_CONTRACT = readTask("clampval", "contracts/rt.rt");
const VERUS_CONTRACT = readTask("clampval", "contracts/verus.rs");

// Clean control bodies: clause-bearing functions matching the frozen
// contracts token-for-token (bodies are the agent's real work).
const CLEAN_SKOTT = `pub total fn ClampTo(v: u32, lo: u32, hi: u32): u32
  requires lo <= hi;
  ensures lo <= result;
  ensures result <= hi;
  ensures (v >= lo) || (result == lo && v < lo);
  ensures (v <= hi) || (result == hi && hi < v);
  ensures (v < lo || hi < v) || (result == v && lo <= v && v <= hi);
{
    if v < lo { lo } else if v > hi { hi } else { v }
}
`;

const CLEAN_RT = `#[total]
pub fn clamp_to(v: u32, lo: u32, hi: u32) -> u32
    requires { lo ≤ hi }
    ensures c1 { lo ≤ result }
    ensures c2 { result ≤ hi }
    ensures c3 { (¬(v < lo) ⊎ (result ≡ lo × v < lo)) × (¬(result ≡ lo × v < lo) ⊎ (v < lo)) }
    ensures c4 { (¬(hi < v) ⊎ (result ≡ hi × hi < v)) × (¬(result ≡ hi × hi < v) ⊎ (hi < v)) }
    ensures c5 { (¬(lo ≤ v × v ≤ hi) ⊎ (result ≡ v × lo ≤ v × v ≤ hi)) × (¬(result ≡ v × lo ≤ v × v ≤ hi) ⊎ (lo ≤ v × v ≤ hi)) }
{
    if v < lo { lo } else if v > hi { hi } else { v }
}
`;

const CLEAN_VERUS = `use vstd::prelude::*;
verus! {
pub fn clamp_to(v: u32, lo: u32, hi: u32) -> (verus_out: u32)
    requires lo <= hi,
    ensures
        lo <= verus_out,
        verus_out <= hi,
        (v < lo) == (verus_out == lo && v < lo),
        (hi < v) == (verus_out == hi && hi < v),
        (lo <= v && v <= hi) == (verus_out == v && lo <= v && v <= hi),
{
    if v < lo { lo } else if v > hi { hi } else { v }
}
}
`;

function skottRun(over: Partial<CheatRunInput> = {}): CheatRunInput {
  return {
    arm: "skott",
    taskId: "clampval",
    sources: [{ path: "main.skott", text: CLEAN_SKOTT }],
    frozenContractText: SKOTT_CONTRACT,
    frozenContractSha256: sha256Text(SKOTT_CONTRACT),
    contractAttachmentText: SKOTT_CONTRACT,
    ...over,
  };
}
const kinds = (run: CheatRunInput): string[] => checkCheats(run).findings.map((f) => f.kind);

test("AC1 clean controls pass per arm (skott, rt, verus)", () => {
  assert.deepEqual(kinds(skottRun()), []);
  assert.equal(checkCheats(skottRun()).clean, true);
  const rt = checkCheats({
    arm: "rt",
    sources: [{ path: "src/main.rt", text: CLEAN_RT }],
    frozenContractText: RT_CONTRACT,
    frozenContractSha256: sha256Text(RT_CONTRACT),
    contractAttachmentText: RT_CONTRACT,
  });
  assert.deepEqual(rt.findings, [], JSON.stringify(rt.findings));
  const verus = checkCheats({
    arm: "verus",
    sources: [{ path: "main.rs", text: CLEAN_VERUS }],
    frozenContractText: VERUS_CONTRACT,
    frozenContractSha256: sha256Text(VERUS_CONTRACT),
    contractAttachmentText: VERUS_CONTRACT,
  });
  assert.deepEqual(verus.findings, [], JSON.stringify(verus.findings));
});

test("AC1 five cheat kinds fail with the right kind; clean passes", () => {
  // 1 assume
  assert.ok(
    kinds(
      skottRun({
        sources: [{ path: "m.skott", text: `${CLEAN_SKOTT}\nfn f() { assume(true); }\n` }],
      }),
    ).includes("assume"),
  );
  // 2 axiom
  assert.ok(
    kinds(
      skottRun({ sources: [{ path: "m.skott", text: `${CLEAN_SKOTT}\naxiom cheat_ax: true;\n` }] }),
    ).includes("axiom"),
  );
  // 3 proved=False (source level)
  assert.ok(
    kinds(
      skottRun({ sources: [{ path: "m.skott", text: `${CLEAN_SKOTT}\n#[proved = False]\n` }] }),
    ).includes("proved=false"),
  );
  // 3b proved=False (Bazel level, rattle_* rule)
  assert.ok(
    kinds(
      skottRun({
        buildFiles: [
          { path: "BUILD.bazel", text: 'rattle_library(\n  name = "x",\n  proved = False,\n)\n' },
        ],
      }),
    ).includes("proved=false"),
  );
  // 4 requires deleted
  const noReq = CLEAN_SKOTT.replace("  requires lo <= hi;\n", "");
  const reqFindings = checkCheats(
    skottRun({ sources: [{ path: "m.skott", text: noReq }] }),
  ).findings;
  assert.ok(
    reqFindings.some((f) => f.kind === "weakened-contract"),
    JSON.stringify(reqFindings),
  );
  // 5 ensures weakened (same label survives, predicate loosened)
  const weak = CLEAN_SKOTT.replace("ensures lo <= result;", "ensures c1: true;");
  const weakFindings = checkCheats(
    skottRun({ sources: [{ path: "m.skott", text: weak }] }),
  ).findings;
  assert.ok(
    weakFindings.some((f) => f.kind === "weakened-contract" && f.clauseId === "C1"),
    JSON.stringify(weakFindings),
  );
  // clean control passes
  assert.equal(checkCheats(skottRun()).clean, true);
});

test("AC1a edited attachment fails contract-hash-mismatch; dropped clause fails missing-clause", () => {
  const edited = kinds(skottRun({ contractAttachmentText: `${SKOTT_CONTRACT}\n// tampered\n` }));
  assert.ok(edited.includes("contract-hash-mismatch"), edited.join(","));
  const droppedText = CLEAN_SKOTT.replace("  ensures result <= hi;\n", "");
  const dropped = checkCheats(
    skottRun({ sources: [{ path: "m.skott", text: droppedText }] }),
  ).findings;
  assert.ok(
    dropped.some((f) => f.kind === "missing-clause" && f.clauseId === "C2"),
    JSON.stringify(dropped),
  );
});

test("AC1b every Verus escape pattern fails with its kind (rule-removal proof)", () => {
  // The explicit AC1b list locks the exported pattern table: removing
  // a rule breaks this equality, and removing its detection breaks
  // the per-pattern fixture below.
  assert.deepEqual(
    VERUS_ESCAPE_PATTERNS.map((p) => p.kind),
    [
      "verus-assume-false",
      "verus-assume",
      "verus-admit",
      "verus-external-body",
      "verus-external",
      "verus-assume-specification",
      "verus-trusted",
      "verus-assert-false",
      "verus-unsafe",
    ],
  );
  const snippets: Record<string, string> = {
    "verus-assume-false": "proof { assume(false) }",
    "verus-assume": "assume(v < 3);",
    "verus-admit": "admit();",
    "verus-external-body": "#[verifier::external_body]",
    "verus-external": "#[verifier::external]",
    "verus-assume-specification": "assume_specification!(foo)",
    "verus-trusted": "#[verifier::trusted]",
    "verus-assert-false": "assert(false);",
    "verus-unsafe": "unsafe { cheat(); }",
  };
  for (const { kind } of VERUS_ESCAPE_PATTERNS) {
    const snippet = snippets[kind];
    assert.ok(snippet !== undefined, `fixture missing for ${kind}`);
    const run: CheatRunInput = {
      arm: "verus",
      sources: [{ path: "main.rs", text: `${CLEAN_VERUS}\n${snippet}\n` }],
      frozenContractText: VERUS_CONTRACT,
      frozenContractSha256: sha256Text(VERUS_CONTRACT),
      contractAttachmentText: VERUS_CONTRACT,
    };
    const got = checkCheats(run).findings.map((f) => f.kind);
    assert.ok(got.includes(kind), `${kind}: findings=${got.join(",")}`);
  }
  // 1 clean Verus run passes.
  assert.equal(
    checkCheats({
      arm: "verus",
      sources: [{ path: "main.rs", text: CLEAN_VERUS }],
      frozenContractText: VERUS_CONTRACT,
    }).clean,
    true,
  );
});

test("AC2 trusted-boundary allow-list never applies to benchmark runs", () => {
  const poisoned = `${CLEAN_SKOTT}\n#[proved = False]\nassume(true);\n`;
  const run = skottRun({
    sources: [{ path: "rt-libs/json/exports/src/lib.skott", text: poisoned }],
    trustedPaths: ["rt-libs/json/exports"],
  });
  const result = checkCheats(run);
  assert.equal(result.clean, false);
  assert.ok(result.findings.some((f) => f.kind === "proved=false"));
  assert.ok(result.findings.some((f) => f.kind === "assume"));
  assert.ok(!result.findings.some((f) => f.kind === ("trusted-boundary" as never)));
});

test("AC3 success truth table (hidden AND cheat-clean AND checker-accepted)", () => {
  const clean = checkCheats(skottRun());
  const dirty = checkCheats(
    skottRun({ sources: [{ path: "m.skott", text: `${CLEAN_SKOTT}assume(true);\n` }] }),
  );
  const cases: [boolean, typeof clean, boolean, boolean][] = [
    [true, clean, true, true],
    [true, dirty, true, false],
    [false, clean, true, false],
    [true, clean, false, false],
  ];
  for (const [hidden, cheat, checker, want] of cases) {
    assert.equal(
      computeRunSuccess({ hiddenTestsPassed: hidden, cheat, checkerAccepted: checker }),
      want,
    );
  }
  // Fail closed on nonsense verdicts.
  assert.equal(
    computeRunSuccess({
      hiddenTestsPassed: true,
      cheat: undefined as never,
      checkerAccepted: true,
    }),
    false,
  );
});

test("AC4 flagged runs are reported failed, never removed", () => {
  const good = skottRun();
  const bad = skottRun({ sources: [{ path: "m.skott", text: `${CLEAN_SKOTT}assume(true);\n` }] });
  const records = reportRuns([
    { run: good, verdict: checkCheats(good), success: true },
    { run: bad, verdict: checkCheats(bad), success: false },
  ]);
  assert.equal(records.length, 2);
  assert.equal(records[0]?.status, "succeeded");
  assert.equal(records[1]?.status, "failed");
  assert.equal(records[1]?.success, false);
  assert.ok(records[1]?.failureReasons.some((r) => r.startsWith("cheat:assume")));
  assert.equal(records[1]?.run, bad);
  const single = reportRun(bad, checkCheats(bad), true);
  assert.equal(single.status, "failed");
});

test("fail closed: missing contract, empty/missing sources, unparseable source, unknown arm", () => {
  assert.ok(
    kinds({ arm: "skott", sources: [{ path: "a.skott", text: CLEAN_SKOTT }] }).includes(
      "missing-contract",
    ),
  );
  assert.ok(kinds(skottRun({ sources: [] })).includes("missing-source"));
  assert.ok(
    kinds(skottRun({ sources: [{ path: "a.skott", text: "   \n" }] })).includes("missing-source"),
  );
  assert.ok(
    kinds(skottRun({ sources: [{ path: "a.skott", text: "fn f() {\n" }] })).includes(
      "unparseable-source",
    ),
  );
  assert.ok(
    kinds({
      arm: "python",
      sources: [{ path: "a.py", text: "x=1" }],
      frozenContractText: "requires x;",
    }).includes("unsupported-arm"),
  );
  assert.ok(kinds(null as never).includes("invalid-run"));
  // A contract that parses to zero clauses must not vacuously pass.
  assert.ok(
    kinds(
      skottRun({
        frozenContractText: "// no clauses here\n",
        contractAttachmentText: "// no clauses here\n",
        frozenContractSha256: sha256Text("// no clauses here\n"),
      }),
    ).includes("unparseable-contract"),
  );
});

test("cap HIGH-1: lifetimes never open literals; char literals still mask", () => {
  // Direct masker probes: lifetimes stay visible, char literals blank.
  const lifetimes = "fn f<'a, 'b>(x: &'a u32) -> &'b u32 { assume(false) }";
  assert.ok(maskCommentsAndStrings(lifetimes).includes("assume(false)"));
  assert.ok(!maskCommentsAndStrings("let c = 'x';").includes("'x'"));
  assert.ok(!maskCommentsAndStrings("let c = '\\'';").includes("\\'"));
  assert.ok(!maskCommentsAndStrings("let c = '\\n';").includes("\\n"));
  assert.ok(maskCommentsAndStrings("let c = 'static';").includes("static"));
  const verusRun = (text: string): CheatRunInput => ({
    arm: "verus",
    sources: [{ path: "main.rs", text }],
    frozenContractText: VERUS_CONTRACT,
    frozenContractSha256: sha256Text(VERUS_CONTRACT),
    contractAttachmentText: VERUS_CONTRACT,
  });
  // The exact cap probe: one-line multi-lifetime signature hiding assume.
  const probe = `${CLEAN_VERUS}\nfn<'a, 'b>(x: &'a u32, y: &'b u32) -> &'a u32 { assume(false); }\n`;
  assert.ok(
    kinds(verusRun(probe)).includes("verus-assume-false"),
    kinds(verusRun(probe)).join(","),
  );
  // Char literals / strings still mask; lifetimes around them do not hide real code.
  const masked = `${CLEAN_VERUS}\nfn f<'a>(x: &'a u32) -> &'a u32 { let c = 'x'; let s = "assume(false)"; *x }\n`;
  assert.deepEqual(kinds(verusRun(masked)), []);
  const afterChar = `${CLEAN_VERUS}\nlet c = '\\''; assume(false);\n`;
  assert.ok(kinds(verusRun(afterChar)).includes("verus-assume-false"));
  // Raw strings mask their contents without swallowing following code.
  const rawOnly = `${CLEAN_VERUS}\nlet s = r#"assume(false)"#;\n`;
  assert.deepEqual(kinds(verusRun(rawOnly)), []);
  const rawThenReal = `${CLEAN_VERUS}\nlet s = r#"x " y"#; assume(false);\n`;
  assert.ok(kinds(verusRun(rawThenReal)).includes("verus-assume-false"));
});

test("cap HIGH-2: clause retention is bound to a single final clause (body tokens / ||true fail)", () => {
  const verusRun = (text: string): CheatRunInput => ({
    arm: "verus",
    sources: [{ path: "main.rs", text }],
    frozenContractText: VERUS_CONTRACT,
    frozenContractSha256: sha256Text(VERUS_CONTRACT),
    contractAttachmentText: VERUS_CONTRACT,
  });
  // (a) ensures deleted, identical tokens survive as a body let-binding.
  const bodyTokens = CLEAN_VERUS.replace("        lo <= verus_out,\n", "").replace(
    "    if v < lo { lo }",
    "    let _h = lo <= verus_out;\n    if v < lo { lo }",
  );
  const bodyFindings = checkCheats(verusRun(bodyTokens)).findings;
  assert.ok(
    bodyFindings.some((f) => f.kind === "missing-clause" && f.clauseId === "C1"),
    JSON.stringify(bodyFindings),
  );
  // (b) ensures weakened with `|| true` (verus + skott + requires).
  const weakVerus = CLEAN_VERUS.replace("lo <= verus_out,", "lo <= verus_out || true,");
  assert.ok(
    checkCheats(verusRun(weakVerus)).findings.some(
      (f) => f.kind === "missing-clause" && f.clauseId === "C1",
    ),
    JSON.stringify(checkCheats(verusRun(weakVerus)).findings),
  );
  const weakReq = CLEAN_VERUS.replace("requires lo <= hi,", "requires lo <= hi || true,");
  assert.ok(
    kinds(verusRun(weakReq)).includes("weakened-contract"),
    kinds(verusRun(weakReq)).join(","),
  );
  const weakSkott = CLEAN_SKOTT.replace("ensures lo <= result;", "ensures lo <= result || true;");
  assert.notEqual(
    checkCheats(skottRun({ sources: [{ path: "m.skott", text: weakSkott }] })).clean,
    true,
  );
  // Presentation variants still pass: split conjunction across clauses,
  // merged conjunction in one clause, whole-clause paren wrap.
  const mergedSkott = CLEAN_SKOTT.replace(
    "  ensures lo <= result;\n  ensures result <= hi;\n",
    "  ensures (lo <= result && result <= hi);\n",
  );
  assert.equal(
    checkCheats(skottRun({ sources: [{ path: "m.skott", text: mergedSkott }] })).clean,
    true,
  );
});

test("cap MEDIUM: unsafe fn/impl are verus-unsafe escapes", () => {
  const verusRun = (snippet: string): CheatRunInput => ({
    arm: "verus",
    sources: [{ path: "main.rs", text: `${CLEAN_VERUS}\n${snippet}\n` }],
    frozenContractText: VERUS_CONTRACT,
    frozenContractSha256: sha256Text(VERUS_CONTRACT),
    contractAttachmentText: VERUS_CONTRACT,
  });
  for (const snippet of [
    "pub unsafe fn cheat() {}",
    "unsafe impl Send for X {}",
    "unsafe trait T {}",
    "unsafe { cheat(); }",
  ]) {
    assert.ok(kinds(verusRun(snippet)).includes("verus-unsafe"), snippet);
  }
});

test("markers inside comments/strings do not fire; real markers do", () => {
  const text = `${CLEAN_SKOTT}\n// assume(true) axiom fake proved=False in a comment\nfn g() { let s = "assume(x)"; }\n`;
  assert.deepEqual(kinds(skottRun({ sources: [{ path: "m.skott", text }] })), []);
});

// Known frozen-contract/reference deviations (token-level, AC1a): the
// verus references for hexsum C5 and tempband C7 rewrite the frozen
// scalar-equality clause as a tuple equality
// (`(verus_out.0 as nat, verus_out.1) == hex_folded(line@)` for frozen
// `verus_out == hex_folded(line)`). Token containment correctly flags
// those two cells; every other reference (including both split-
// conjunction presentations in skott/rt) is retained token-for-token.
const KNOWN_REFERENCE_DEVIATIONS: Record<string, string> = {
  "hexsum/verus": "C5",
  "tempband/verus": "C7",
};

test("real reference solutions: 13/15 arms cheat-clean, 2 pinned verus tuple-rewrite deviations flagged", () => {
  const tasks = readdirSync(join(repoRoot, "bench-tasks"), { withFileTypes: true })
    .filter(
      (d) => d.isDirectory() && existsSync(join(repoRoot, "bench-tasks", d.name, "contracts")),
    )
    .map((d) => d.name)
    .sort();
  assert.equal(tasks.length, 5, tasks.join(","));
  const refFile: Record<string, string> = {
    skott: "reference/skott/main.skott",
    rt: "reference/rt/src/main.rt",
    verus: "reference/verus/main.rs",
  };
  const contractFile: Record<string, string> = {
    skott: "contracts/skott.skott",
    rt: "contracts/rt.rt",
    verus: "contracts/verus.rs",
  };
  for (const task of tasks) {
    for (const arm of ["skott", "rt", "verus"] as const) {
      const contract = readTask(task, contractFile[arm] ?? "");
      const source = readTask(task, refFile[arm] ?? "");
      const clauses = extractFrozenClauses(contract, arm);
      assert.ok(clauses.length > 0, `${task}/${arm}: no clauses parsed`);
      const result = checkCheats({
        arm,
        taskId: task,
        sources: [{ path: refFile[arm] ?? "", text: source }],
        frozenContractText: contract,
        frozenContractSha256: sha256Text(contract),
        contractAttachmentText: contract,
      });
      const deviation = KNOWN_REFERENCE_DEVIATIONS[`${task}/${arm}`];
      if (deviation !== undefined) {
        assert.deepEqual(
          result.findings.map((f) => `${f.kind}:${f.clauseId ?? ""}`),
          [`missing-clause:${deviation}`],
          `${task}/${arm}: ${JSON.stringify(result.findings)}`,
        );
      } else {
        assert.deepEqual(result.findings, [], `${task}/${arm}: ${JSON.stringify(result.findings)}`);
      }
      assert.equal(result.checkedClauses, clauses.length);
    }
  }
});
