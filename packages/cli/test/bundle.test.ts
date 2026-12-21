// E02-S10: single-file bundle + cold-start fast path.
// AC1: `pnpm --filter cli bundle` emits dist/skott.js (ESM) and
// dist/skott.cjs (CJS, the SEA input); no .ts in the npm tarball.
// AC3: `version` touches no heavy module (light bin entry) and no
// esbuild metafile input contains node_modules/typescript.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION as PROTOCOL_SCHEMA_VERSION } from "../../protocol/src/index.ts";
import { SCHEMA_VERSION, SKOTT_VERSION } from "../src/version.ts";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const binSrc = join(pkgRoot, "src", "bin.ts");

function runNode(args: string[], cwd: string = pkgRoot) {
  const res = spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
  assert.equal(res.error, undefined, `spawn failed: ${String(res.error)}`);
  return res;
}

test("E02-S10: light version constants equal protocol's SCHEMA_VERSION (no drift)", () => {
  assert.equal(SCHEMA_VERSION, PROTOCOL_SCHEMA_VERSION);
  assert.match(SKOTT_VERSION, /^\d+\.\d+\.\d+$/);
});

test("E02-S10 AC3: bin.ts statically imports only light modules (index is a dynamic import)", () => {
  const src = readFileSync(binSrc, "utf8");
  const staticImports = [...src.matchAll(/^import[^\n]*from\s+"([^"]+)"/gm)].map((m) => m[1]);
  assert.deepEqual(staticImports.sort(), ["./argv.ts", "./exit-codes.ts", "./version.ts"]);
  assert.match(src, /await import\("\.\/index\.ts"\)/, "heavy entry is lazy-imported");
  assert.ok(!src.includes("@skott-lang/protocol"), "bin must not import zod schemas");
  assert.ok(!src.includes("@skott-lang/transpiler"), "bin must not import the transpiler");
});

test("E02-S10 AC3: `bin.ts version --json` fast path answers without the heavy entry", () => {
  const res = runNode([binSrc, "version", "--json"]);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout.trim()), {
    version: SKOTT_VERSION,
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
  });
});

test("E02-S10 AC1/AC3: bundle emits ESM + CJS, metafile has no typescript input, both run version", () => {
  const bundled = runNode([join(pkgRoot, "scripts", "bundle.mjs")]);
  assert.equal(bundled.status, 0, `${bundled.stdout}\n${bundled.stderr}`);

  const esm = join(pkgRoot, "dist", "skott.js");
  const cjs = join(pkgRoot, "dist", "skott.cjs");
  assert.ok(existsSync(esm), "dist/skott.js exists");
  assert.ok(existsSync(cjs), "dist/skott.cjs exists");

  for (const metaPath of [`${esm}.meta.json`, `${cjs}.meta.json`]) {
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { inputs: Record<string, unknown> };
    const offenders = Object.keys(meta.inputs).filter((p) =>
      p.split(/[\\/]/).join("/").includes("node_modules/typescript"),
    );
    assert.deepEqual(offenders, [], `${metaPath} must not bundle typescript`);
  }

  const esmText = readFileSync(esm, "utf8");
  assert.ok(esmText.length > 0, "ESM bundle non-empty");
  assert.ok(esmText.startsWith("#!"), "ESM bundle keeps the executable shebang (npm bin)");

  for (const artifact of [esm, cjs]) {
    const res = runNode([artifact, "version", "--json"]);
    assert.equal(res.status, 0, `${artifact}: ${res.stderr}`);
    assert.deepEqual(JSON.parse(res.stdout.trim()), {
      version: SKOTT_VERSION,
      schemaVersion: PROTOCOL_SCHEMA_VERSION,
    });
  }
});

// Cap TC#BE-FAILPATH-SWEEP (E02-S10 round 2): the new failure
// branches must be driven through their PRODUCER paths, not only
// exercised live. (1) The metafile typescript-assert, via the
// `metafile-check.mjs` CLI over fixture metafiles. (2) build-sea's
// parseArgs/run/pin enforcement, via subprocess exit codes.
// (3) policy-sandbox `hostScriptPath` fail-closed branch, via a
// CJS bundle of `startJob` (CJS has no `import.meta.url`).

test("E02-S10 cap: metafile-check CLI rejects a typescript-input fixture, accepts a clean one", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-meta-"));
  const script = join(pkgRoot, "scripts", "metafile-check.mjs");
  const dirty = join(dir, "dirty.meta.json");
  writeFileSync(
    dirty,
    JSON.stringify({
      inputs: {
        "../node_modules/typescript/lib/typescript.js": {},
        "src/index.ts": {},
      },
    }),
  );
  const bad = runNode([script, dirty], dir);
  assert.equal(bad.status, 1, `dirty metafile must exit 1: ${bad.stdout}`);
  assert.match(bad.stderr, /AC3 violated/);
  assert.match(bad.stderr, /node_modules\/typescript\/lib\/typescript\.js/, "names the offender");

  const clean = join(dir, "clean.meta.json");
  writeFileSync(clean, JSON.stringify({ inputs: { "src/index.ts": {} } }));
  const ok = runNode([script, clean], dir);
  assert.equal(ok.status, 0, `clean metafile must exit 0: ${ok.stderr}`);

  const missing = runNode([script, join(dir, "nope.meta.json")], dir);
  assert.equal(missing.status, 1, "unreadable metafile exits 1");
  assert.match(missing.stderr, /cannot read\/parse/);
});

function fakeNode(dir: string, body: string): string {
  const bin = join(dir, "fake-node");
  writeFileSync(bin, `#!/bin/sh\n${body}\n`, "utf8");
  chmodSync(bin, 0o755);
  return bin;
}

test("E02-S10 cap: build-sea subprocess exits 1 on bad args, off-pin node, and failing node", () => {
  const script = join(pkgRoot, "scripts", "build-sea.mjs");
  const dir = mkdtempSync(join(tmpdir(), "skott-sea-"));
  const dummyMain = join(dir, "skott.cjs");
  writeFileSync(dummyMain, "// dummy SEA main\n");
  const dummyPostject = join(dir, "postject-cli.js");
  writeFileSync(dummyPostject, "// dummy postject\n");
  const outDir = join(dir, "out");

  for (const [args, pattern] of [
    [["--bogus"], /unknown argument --bogus/],
    [["--target"], /--target requires a value/],
    [["--target", "windows-x64"], /--target must be linux-x64 or darwin-arm64/],
  ] as const) {
    const res = runNode([script, ...args], dir);
    assert.equal(res.status, 1, `${args.join(" ")} must exit 1: ${res.stdout}`);
    assert.match(res.stderr, pattern);
  }

  const hostTarget =
    process.platform === "linux" && process.arch === "x64"
      ? "linux-x64"
      : process.platform === "darwin" && process.arch === "arm64"
        ? "darwin-arm64"
        : null;
  if (hostTarget === null) return;
  const base = [
    "--target",
    hostTarget,
    "--main",
    dummyMain,
    "--postject",
    dummyPostject,
    "--out",
    outDir,
  ];

  const offPin = fakeNode(dir, "echo v26.0.0-fake");
  const pinned = runNode([script, ...base, "--node", offPin], dir);
  assert.equal(pinned.status, 1, `off-pin node must exit 1: ${pinned.stdout}`);
  assert.match(pinned.stderr, /Node version pin mismatch/);
  assert.match(pinned.stderr, /\.nvmrc pins v\d+\.\d+\.\d+/);
  assert.ok(!existsSync(join(outDir, "skott")), "off-pin SEA binary must not be produced");

  const failing = fakeNode(dir, "echo boom >&2; exit 3");
  const failed = runNode([script, ...base, "--node", failing], dir);
  assert.equal(failed.status, 1, `failing node must exit 1: ${failed.stdout}`);
  assert.match(failed.stderr, /\[sea\] node --version failed/);
  assert.match(failed.stderr, /boom/);

  const noNode = runNode([script, ...base, "--node", join(dir, "no-such-node")], dir);
  assert.equal(noNode.status, 1);
  assert.match(noNode.stderr, /node binary not found/);
  const noMain = runNode(
    [
      script,
      "--target",
      hostTarget,
      "--main",
      join(dir, "no-such.cjs"),
      "--postject",
      dummyPostject,
      "--out",
      outDir,
      "--node",
      offPin,
    ],
    dir,
  );
  assert.equal(noMain.status, 1);
  assert.match(noMain.stderr, /SEA main not found/);
});

test("E02-S10 cap: startJob in a CJS bundle fails closed (no jobs-host sibling)", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-cjs-job-"));
  const entry = join(dir, "entry.ts");
  const sandboxSrc = join(pkgRoot, "..", "policy-sandbox", "src", "index.ts");
  writeFileSync(
    entry,
    [
      `import { startJob } from ${JSON.stringify(sandboxSrc)};`,
      "try {",
      `  startJob({ spec: { command: "check", argv: ["true"], projectRoot: ${JSON.stringify(dir)}, actor: "cli" }, jobsRoot: ${JSON.stringify(join(dir, "jobs"))} });`,
      '  console.log("STARTED");',
      "} catch (error) {",
      '  console.error("ERR:" + (error instanceof Error ? error.message : String(error)));',
      "  process.exit(42);",
      "}",
    ].join("\n"),
    "utf8",
  );
  const runner = join(dir, "bundle-it.mjs");
  const outfile = join(dir, "entry.cjs");
  writeFileSync(
    runner,
    [
      'import { createRequire } from "node:module";',
      `const req = createRequire(${JSON.stringify(join(pkgRoot, "package.json"))});`,
      'const { build } = req("esbuild");',
      `await build({ entryPoints: [${JSON.stringify(entry)}], bundle: true, platform: "node", format: "cjs", outfile: ${JSON.stringify(outfile)} });`,
    ].join("\n"),
    "utf8",
  );
  const bundled = runNode([runner], dir);
  assert.equal(bundled.status, 0, `fixture bundle failed: ${bundled.stderr}`);
  const res = runNode([outfile], dir);
  assert.equal(
    res.status,
    42,
    `fail-closed branch must exit 42: stdout=${res.stdout} stderr=${res.stderr}`,
  );
  assert.ok(!res.stdout.includes("STARTED"), "no job may start without a host script");
  assert.match(res.stderr, /ERR:detached job host script \(jobs-host\.js\) not found/);
});
