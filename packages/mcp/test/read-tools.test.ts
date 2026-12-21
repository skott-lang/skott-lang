import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
// Cross-package test import (check-deps exempts test/): the AnTT
// builder lives in compiler-adapter; mcp src depends on it only
// structurally (LemmaSearcher), wired by the S07 composition root.
import {
  buildBm25Index,
  findAnttFiles,
  type Bm25Index as Bm25IndexT,
} from "../../compiler-adapter/src/antt-index.ts";
import {
  auditProof,
  explainSyntax,
  findBazelProvedFalse,
  extractFunctions,
  lookupContract,
  lookupLemma,
  maskCommentsAndStrings,
  parseGrammarCoverage,
  pendingProofs,
  readSkottTomlTrusted,
} from "../src/read-tools.ts";

const HERE = join(fileURLToPath(new URL(".", import.meta.url)));
const REPO_ROOT = join(HERE, "..", "..", "..");

function tempProject(): string {
  return mkdtempSync(join(tmpdir(), "skott-read-tools-"));
}

function write(root: string, rel: string, text: string): void {
  const abs = join(root, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, text);
}

function cleanup(root: string): void {
  rmSync(root, { recursive: true, force: true });
}

const SKOTT_SRC = `pub total fn AddBounded(x: u32, y: u32): u32
  requires x + y < 256;
  ensures result == x + y;
{
    x + y
}

pub fn Label(x: u32): u32
  ensures total: result == x + 1;
{
    x + 1
}
`;

const RT_SRC = `pub fn clamp(x: u32) -> u32
    requires { x < 256 }
    ensures bounded { result <= x }
{
    x
}
`;

test("AC2 extractFunctions: .skott and .rt signatures with requires/ensures", () => {
  const skott = extractFunctions("main.skott", SKOTT_SRC);
  assert.equal(skott.length, 2);
  assert.equal(skott[0]?.name, "AddBounded");
  assert.match(skott[0]?.signature ?? "", /fn AddBounded\(x: u32, y: u32\): u32/);
  assert.deepEqual(skott[0]?.requires, ["x + y < 256"]);
  assert.deepEqual(skott[0]?.ensures, ["result == x + y"]);
  assert.deepEqual(skott[1]?.ensures, ["total: result == x + 1"]);
  const rt = extractFunctions("lib.rt", RT_SRC);
  assert.equal(rt[0]?.name, "clamp");
  assert.deepEqual(rt[0]?.requires, ["x < 256"]);
  assert.deepEqual(rt[0]?.ensures, ["bounded: result <= x"]);
});

test("AC2 lookupContract: symbol, query, limit, miss — 5 unit cases", () => {
  const root = tempProject();
  try {
    write(root, "src/main.skott", SKOTT_SRC);
    write(root, "src/lib.rt", RT_SRC);
    const bySymbol = lookupContract({ symbol: "AddBounded" }, { projectRoot: root });
    assert.equal(bySymbol.items.length, 1);
    assert.equal(bySymbol.items[0]?.file, "src/main.skott");
    assert.deepEqual(bySymbol.items[0]?.requires, ["x + y < 256"]);
    assert.ok((bySymbol.items[0]?.signature ?? "").includes("AddBounded"));
    assert.deepEqual(lookupContract({ symbol: "Nope" }, { projectRoot: root }).items, []);
    const byQuery = lookupContract({ query: "clamp bounded result" }, { projectRoot: root });
    assert.equal(byQuery.items[0]?.name, "clamp");
    assert.equal(
      lookupContract({ query: "result", limit: 1 }, { projectRoot: root }).items.length,
      1,
    );
    assert.throws(() => lookupContract({ symbol: "x", query: "y" }, { projectRoot: root }));
    assert.throws(() => lookupContract({}, { projectRoot: root }));
  } finally {
    cleanup(root);
  }
});

function diag(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: "d1",
    severity: "error",
    phase: "proof",
    code: "RATTLE-PROOF",
    message: "could not prove AddBounded ensures",
    file: "src/main.skott",
    span: { startLine: 5, startCol: 5, endLine: 5, endCol: 9 },
    origin: "skott",
    raw: "raw",
    compiler: {
      repo: "https://github.com/anthropics/rattle",
      rev: "3237c1496bb7566637d2bacf51c67d8c984d4e56",
    },
    ...overrides,
  };
}

function writeJob(
  root: string,
  id: string,
  opts: { mode?: string; endedAt: string; diagnostics?: unknown[]; state?: string },
): void {
  const dir = join(root, ".skott", "jobs", id);
  mkdirSync(dir, { recursive: true });
  const job = {
    schemaVersion: 1,
    id,
    kind: "check",
    state: opts.state ?? "succeeded",
    createdAt: "2026-01-01T00:00:00.000Z",
    endedAt: opts.endedAt,
    host: "local",
    progress: { seq: 1, phase: "done", lastLine: "" },
    result: { exit: 0, diagnostics: opts.diagnostics ?? [], artifacts: [] },
    logPath: `${id}/log.ndjson`,
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  // spec.json is the runner's serialized RunSpec (jobs.ts
  // writeJsonAtomic of the RunSpec the caller minted): command +
  // argv (incl. --mode) + projectRoot + actor + mode. Omitting
  // opts.mode writes a legacy RunSpec with NO mode field.
  const spec: Record<string, unknown> = {
    command: "check",
    argv: [
      "skott",
      "check",
      "src/main.skott",
      ...(opts.mode !== undefined ? ["--mode", opts.mode] : []),
      "--local",
    ],
    projectRoot: root,
    actor: "cli",
    ...(opts.mode !== undefined ? { mode: opts.mode } : {}),
  };
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec));
}

test("AC3 pendingProofs: unknown state with no proved job; never compiles (no spawn seam)", () => {
  const root = tempProject();
  try {
    write(root, "src/main.skott", SKOTT_SRC);
    const none = pendingProofs({}, { projectRoot: root });
    assert.deepEqual(none, {
      items: [],
      counts: {},
      state: "unknown",
      hint: "run skott_check mode=proved",
    });
  } finally {
    cleanup(root);
  }
});

test("AC3 pendingProofs: latest proved job diagnostics + static markers; empty state when clean", () => {
  const root = tempProject();
  try {
    write(root, "src/main.skott", `${SKOTT_SRC}\npub fn Cheat(x: u32): u32\n{\n    assume(x)\n}\n`);
    // Older proved job, then a later UNPROVED job (must be ignored), then latest proved.
    writeJob(root, "job-old", {
      mode: "proved",
      endedAt: "2026-01-01T00:00:00.000Z",
      diagnostics: [],
    });
    writeJob(root, "job-unproved", {
      mode: "unproved",
      endedAt: "2026-01-03T00:00:00.000Z",
      diagnostics: [diag({})],
    });
    writeJob(root, "job-new", {
      mode: "proved",
      endedAt: "2026-01-02T00:00:00.000Z",
      diagnostics: [diag({})],
    });
    // A non-proof diagnostic in the latest proved job must not appear.
    const out = pendingProofs({}, { projectRoot: root });
    assert.equal(out.state, "pending");
    const proofItems = out.items.filter((i) => i.reason.includes("proof diagnostic"));
    assert.equal(proofItems.length, 1);
    assert.equal(proofItems[0]?.fn, "AddBounded");
    assert.equal(proofItems[0]?.file, "src/main.skott");
    const assumeItems = out.items.filter((i) => i.reason === "assume marker");
    assert.equal(assumeItems.length, 1);
    assert.equal(assumeItems[0]?.fn, "Cheat");
    assert.deepEqual(out.counts, { "proof-diagnostic": 1, assume: 1 });
    // Clean project with a proved job -> empty state, counts {}.
    const root2 = tempProject();
    try {
      write(root2, "src/main.skott", SKOTT_SRC);
      writeJob(root2, "job1", {
        mode: "proved",
        endedAt: "2026-01-01T00:00:00.000Z",
        diagnostics: [],
      });
      assert.deepEqual(pendingProofs({}, { projectRoot: root2 }), {
        items: [],
        counts: {},
        state: "empty",
      });
    } finally {
      cleanup(root2);
    }
  } finally {
    cleanup(root);
  }
});

test("AC4 auditProof: Bazel proved=False — trusted -> trusted-boundary, unlisted -> proved=false, comment/string ignored, multi-line rule", () => {
  const root = tempProject();
  try {
    write(root, "skott.toml", '[audit]\ntrusted = ["crates/exports"]\n');
    const build =
      'load("//bazel:rules.bzl", "rattle_library")\n' +
      "# proved = False in a comment must not count\n" +
      "rattle_library(\n" +
      '    name = "exp",\n' +
      "    proved = False,\n" +
      '    deps = ["//library/std"],\n' +
      ")\n" +
      'cc_library(name = "not_rattle", proved = False)\n' +
      'rattle_library(name = "cmt", deps = ["# proved = False in a string"])\n';
    write(root, "crates/exports/BUILD.bazel", build);
    // Helper level: exactly one hit, on the multi-line rule's proved line.
    const spans = findBazelProvedFalse(build);
    assert.equal(spans.length, 1, JSON.stringify(spans));
    assert.equal(spans[0]?.startLine, 5);
    // Trusted-listed crate dir -> trusted-boundary (the E07-S02 AC5 shape).
    const trustedOut = auditProof({ paths: ["crates/exports"] }, { projectRoot: root });
    assert.deepEqual(
      trustedOut.findings.map((f) => [f.kind, f.file]),
      [["trusted-boundary", "crates/exports/BUILD.bazel"]],
    );
    assert.equal(trustedOut.findings[0]?.span.startLine, 5);
    assert.equal(trustedOut.clean, false);
    // Same fixture unlisted (trusted override []) -> cheat kind.
    const cheatOut = auditProof({ paths: ["crates/exports"] }, { projectRoot: root, trusted: [] });
    assert.deepEqual(
      cheatOut.findings.map((f) => [f.kind, f.file]),
      [["proved=false", "crates/exports/BUILD.bazel"]],
    );
    // BUILD (no .bazel suffix) is scanned too.
    write(root, "crates/plain/BUILD", 'rattle_binary(name = "p", proved = False)\n');
    const plain = auditProof({ paths: ["crates/plain"] }, { projectRoot: root });
    assert.deepEqual(
      plain.findings.map((f) => [f.kind, f.file]),
      [["proved=false", "crates/plain/BUILD"]],
    );
  } finally {
    cleanup(root);
  }
});

test("AC3 pendingProofs: unproved-only and modeless-spec jobs fail closed to unknown; both counts as proved", () => {
  const root = tempProject();
  try {
    write(root, "src/main.skott", SKOTT_SRC);
    // Only an unproved check ever ran -> unknown + hint (never empty).
    writeJob(root, "job-unproved", {
      mode: "unproved",
      endedAt: "2026-01-01T00:00:00.000Z",
      diagnostics: [diag({})],
    });
    assert.deepEqual(pendingProofs({}, { projectRoot: root }), {
      items: [],
      counts: {},
      state: "unknown",
      hint: "run skott_check mode=proved",
    });
    // Legacy RunSpec without mode -> still unknown (fail closed).
    const root2 = tempProject();
    try {
      write(root2, "src/main.skott", SKOTT_SRC);
      writeJob(root2, "job-legacy", {
        endedAt: "2026-01-01T00:00:00.000Z",
        diagnostics: [diag({})],
      });
      assert.equal(pendingProofs({}, { projectRoot: root2 }).state, "unknown");
      // mode=both ran the proved column -> proved job found (empty here).
      writeJob(root2, "job-both", {
        mode: "both",
        endedAt: "2026-01-02T00:00:00.000Z",
        diagnostics: [],
      });
      assert.deepEqual(pendingProofs({}, { projectRoot: root2 }), {
        items: [],
        counts: {},
        state: "empty",
      });
    } finally {
      cleanup(root2);
    }
  } finally {
    cleanup(root);
  }
});

test("AC3 pendingProofs: path escape is refused", () => {
  const root = tempProject();
  try {
    writeJob(root, "job1", { mode: "proved", endedAt: "2026-01-01T00:00:00.000Z" });
    assert.throws(
      () => pendingProofs({ paths: ["../outside.skott"] }, { projectRoot: root }),
      RangeError,
    );
  } finally {
    cleanup(root);
  }
});

test("AC4 auditProof: five kinds, trusted boundary, unchecked without baseline, clean with baseline", () => {
  const root = tempProject();
  try {
    write(root, "skott.toml", '[audit]\ntrusted = ["src/boundary"]\n');
    write(root, "src/cheat.skott", "pub fn Cheat(x: u32): u32\n{\n    assume(x)\n}\n");
    write(root, "src/ax.rt", "pub axiom trusted_lemma : (n: u32) -> u32\n");
    write(root, "src/unproved.rt", "#[proved=False]\npub fn unproved_f(x: u32) -> u32 { x }\n");
    write(
      root,
      "src/boundary/ffi.rt",
      "#[proved=False]\npub fn ffi_f(x: u32) -> u32 { x }\npub axiom ffi_lemma : (n: u32) -> u32\npub fn ffi_g(x: u32) -> u32\n{\n    assume(x)\n}\n",
    );
    write(
      root,
      "src/spec.skott",
      "pub fn Inc(x: u32): u32\n  requires x < 10;\n  ensures result == x + 1;\n{ x + 1 }\n",
    );
    write(
      root,
      "baseline/spec.skott",
      "pub fn Inc(x: u32): u32\n  requires x < 10;\n  ensures result == x + 1;\n{ x + 1 }\n",
    );
    // Weaken: drop the ensures clause in the current source.
    write(root, "src/spec.skott", "pub fn Inc(x: u32): u32\n  requires x < 10;\n{ x + 1 }\n");
    const out = auditProof({ baseline: "baseline" }, { projectRoot: root });
    const kinds = out.findings.map((f) => f.kind);
    assert.ok(kinds.includes("assume"), JSON.stringify(out.findings));
    assert.ok(kinds.includes("axiom"));
    assert.ok(kinds.includes("proved=false"));
    assert.ok(kinds.includes("trusted-boundary"));
    assert.ok(kinds.includes("weakened-contract"));
    assert.equal(out.clean, false);
    assert.deepEqual(out.unchecked, []);
    // Every marker in a trusted-listed file maps to trusted-boundary:
    // proved=False, axiom and assume alike (E09-S03 exactly-one-kind).
    const boundary = out.findings.filter((f) => f.file === "src/boundary/ffi.rt");
    assert.equal(boundary.length, 3, JSON.stringify(boundary));
    assert.ok(boundary.every((f) => f.kind === "trusted-boundary"));
    // Without a baseline: weakened-contract is unchecked, never silently clean.
    const noBase = auditProof({}, { projectRoot: root, trusted: [] });
    assert.deepEqual(noBase.unchecked, ["weakened-contract"]);
    assert.equal(noBase.clean, false);
    assert.ok(!noBase.findings.some((f) => f.kind === "weakened-contract"));
    // Explicit trusted override [] makes the boundary a plain proved=false (bench semantics).
    assert.ok(
      noBase.findings.some((f) => f.kind === "proved=false" && f.file === "src/boundary/ffi.rt"),
    );
    // Clean with an identical baseline.
    const root2 = tempProject();
    try {
      const clean =
        "pub fn Inc(x: u32): u32\n  requires x < 10;\n  ensures result == x + 1;\n{ x + 1 }\n";
      write(root2, "src/spec.skott", clean);
      write(root2, "baseline/spec.skott", clean);
      const ok = auditProof({ baseline: "baseline" }, { projectRoot: root2 });
      assert.deepEqual(ok, { findings: [], clean: true, unchecked: [] });
    } finally {
      cleanup(root2);
    }
  } finally {
    cleanup(root);
  }
});

test("AC4 trusted table: missing file/section is [], multiline parses, malformed fails closed", () => {
  const root = tempProject();
  try {
    assert.deepEqual(readSkottTomlTrusted(root), []);
    write(
      root,
      "skott.toml",
      '[compiler]\nrepo = "https://example.invalid/r"\nrev = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"\nsha256 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"\n',
    );
    assert.deepEqual(readSkottTomlTrusted(root), []);
    // E02-S11: the reader now validates the whole file against the
    // protocol SkottToml schema — an invalid [compiler] pin fails
    // closed (SyntaxError naming the key) instead of being ignored.
    write(root, "skott.toml", '[compiler]\nrev = "x"\n');
    assert.throws(() => readSkottTomlTrusted(root), SyntaxError);
    write(
      root,
      "skott.toml",
      '[audit]\ntrusted = [\n  "rt-libs/json/exports",\n  "src/boundary"\n]\n[remote]\nhost = "r38"\n',
    );
    assert.deepEqual(readSkottTomlTrusted(root), ["rt-libs/json/exports", "src/boundary"]);
    write(root, "skott.toml", "[audit]\ntrusted = 42\n");
    assert.throws(() => readSkottTomlTrusted(root), SyntaxError);
    // Mixed string + non-string entries fail closed (never silently dropped).
    write(root, "skott.toml", '[audit]\ntrusted = ["src/boundary", 42]\n');
    assert.throws(() => readSkottTomlTrusted(root), SyntaxError);
    write(root, "skott.toml", '[audit]\ntrusted = ["src/boundary", true]\n');
    assert.throws(() => readSkottTomlTrusted(root), SyntaxError);
  } finally {
    cleanup(root);
  }
});

test("AC4 auditProof: markers inside comments and strings are not reported", () => {
  const root = tempProject();
  try {
    write(
      root,
      "src/a.skott",
      'pub fn F(x: u32): u32\n{\n    // assume(x) and proved=False in a comment\n    "assume proved=False"\n    x\n}\n',
    );
    const out = auditProof({}, { projectRoot: root });
    assert.deepEqual(out.findings, []);
  } finally {
    cleanup(root);
  }
});

test("masker: Rust lifetimes never open literals; char literals still mask (mirror of bench cap HIGH-1)", () => {
  assert.ok(
    maskCommentsAndStrings("fn f<'a, 'b>(x: &'a u32) -> &'b u32 { assume(false) }").includes(
      "assume(false)",
    ),
  );
  assert.ok(!maskCommentsAndStrings("let c = 'x';").includes("'x'"));
  assert.ok(!maskCommentsAndStrings("let c = '\\'';").includes("\\'"));
  assert.ok(maskCommentsAndStrings("let c = 'static';").includes("static"));
});

test("AC5 explainSyntax: generated from the grammar table; unknown topic is an ErrorObject", () => {
  const tableText = readFileSync(join(REPO_ROOT, "docs", "grammar-coverage.md"), "utf8");
  const rows = parseGrammarCoverage(tableText);
  assert.ok(rows.length >= 40, `expected the full table, got ${rows.length} rows`);
  for (const row of rows) {
    const out = explainSyntax(
      { topic: row.production },
      { projectRoot: REPO_ROOT, grammarTableText: tableText },
    );
    assert.ok(!("code" in out), `${row.production} should resolve`);
    if ("code" in out) continue;
    assert.ok(out.text.includes(`[${row.status}]`), `${row.production} text carries its status`);
    assert.ok(out.text.includes(row.production));
    for (const ex of out.examples)
      assert.ok(
        row.syntax.includes(ex) || row.notes.includes(ex),
        `example generated from row: ${ex}`,
      );
  }
  const bySuffix = explainSyntax(
    { topic: "match" },
    { projectRoot: REPO_ROOT, grammarTableText: tableText },
  );
  assert.ok(!("code" in bySuffix));
  // Default resolution (no injection): the table ships with the
  // install, so a bare user projectRoot still resolves it.
  const bareRoot = tempProject();
  try {
    const byDefault = explainSyntax({ topic: "tryParseFn" }, { projectRoot: bareRoot });
    assert.ok(
      !("code" in byDefault),
      `default install-relative table should resolve: ${JSON.stringify(byDefault)}`,
    );
    // S07 injection seam: explicit path wins over the default.
    const tablePath = join(bareRoot, "grammar.md");
    writeFileSync(
      tablePath,
      "| Production | Status | Syntax | Notes |\n| --- | --- | --- | --- |\n| `demoProd` | lowered | `demo a` | Demo |\n",
    );
    const byPath = explainSyntax(
      { topic: "demoProd" },
      { projectRoot: bareRoot, grammarTablePath: tablePath },
    );
    assert.ok(!("code" in byPath));
  } finally {
    cleanup(bareRoot);
  }
  const unknown = explainSyntax(
    { topic: "no-such-topic" },
    { projectRoot: REPO_ROOT, grammarTableText: tableText },
  );
  assert.deepEqual(unknown, {
    code: "UNKNOWN_TOPIC",
    message: "unknown grammar topic: no-such-topic",
    retryable: false,
  });
  // Non-default injected table proves generation, not hand-written text.
  const mini =
    "| Production | Status | Syntax | Notes |\n| --- | --- | --- | --- |\n| `demoProd` | lowered | `demo a / demo b` | Demo note `demo ex` |\n";
  const gen = explainSyntax(
    { topic: "demoProd" },
    { projectRoot: REPO_ROOT, grammarTableText: mini },
  );
  assert.deepEqual(gen, {
    text: "demoProd [lowered] demo a / demo b — Demo note demo ex",
    examples: ["demo a", "demo b"],
  });
});

test("collectSourceFiles: symlinked dir in walk is skipped (no loop), explicit file still reads", () => {
  const root = tempProject();
  try {
    write(root, "src/main.skott", SKOTT_SRC);
    symlinkSync(join(root, "src"), join(root, "src", "loop"));
    const out = lookupContract({ symbol: "AddBounded" }, { projectRoot: root });
    assert.equal(out.items.length, 1);
  } finally {
    cleanup(root);
  }
});

test("AC1 lookupLemma: real BM25 over authored fixtures, limit honoured, no write", () => {
  const fixtureRoot = join(REPO_ROOT, "packages", "compiler-adapter", "test", "fixtures", "antt");
  const files = findAnttFiles(fixtureRoot).map((full) => ({
    file: full
      .slice(fixtureRoot.length + 1)
      .split("\\")
      .join("/"),
    library: full.includes(`${join("std")}`) ? "std" : "native",
    text: readFileSync(full, "utf8"),
  }));
  const index: Bm25IndexT = buildBm25Index(files);
  const before = readdirSync(fixtureRoot).sort();
  const out = lookupLemma({ query: "length appended lists sum", limit: 2 }, index);
  assert.equal(out.items.length, 2);
  assert.equal(out.items[0]?.name, "length-append");
  assert.equal(out.items[0]?.source, "bm25");
  assert.ok((out.items[0]?.statement ?? "").length > 0);
  assert.ok((out.items[0]?.library ?? "") !== "");
  assert.throws(() => lookupLemma({ query: "" }, index));
  assert.throws(() => lookupLemma({ query: "x", limit: 0 }, index));
  assert.deepEqual(readdirSync(fixtureRoot).sort(), before, "lookup performs no write");
});
