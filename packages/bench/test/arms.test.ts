import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ARM_VERIFIER_TOOLS,
  BENCH_ARMS,
  BenchManifestSchema,
  ToolNotWiredError,
  armToolchainEnv,
  buildArmSandboxSpec,
  confineProjectPath,
  createDefaultToolExecutor,
  dryRunArm,
  formatDryRun,
  type BenchManifest,
} from "../src/index.ts";
import { buildSandboxArgv, type RunSpec } from "@skott-lang/policy-sandbox";
import { buildCheckSandboxArgvForSource } from "@skott-lang/compiler-adapter";

/** Dry-run compiler opts matching the executor's compilerOpts shape (fake absolute paths; nothing spawns). */
function dryCompiler(projectRoot: string) {
  return {
    rev: "0000000000000000000000000000000000000000",
    compilerTree: "/tmp/bench-compiler-tree",
    bazelPath: "/tmp/bench-bin/bazel",
    outputUserRoot: "/tmp/bench-bazel-out",
    projectRoot,
  };
}
function dryOpts(projectRoot: string) {
  return { projectRoot, compiler: dryCompiler(projectRoot) };
}

async function committedManifest(): Promise<BenchManifest> {
  const url = new URL("../../../bench/manifest.json", import.meta.url);
  return BenchManifestSchema.parse(JSON.parse(await readFile(url, "utf8")) as unknown);
}

const BWRAP_FLAGS = [
  "--unshare-net",
  "--unshare-pid",
  "--unshare-ipc",
  "--die-with-parent",
  "--new-session",
  "--clearenv",
  "--cap-drop",
  "--proc",
  "--tmpfs",
];

test("AC1: shared write_file/read_file schemas are identical across all 4 arms; skott and rt MCP tools identical", async () => {
  const manifest = await committedManifest();
  const byArm = new Map(
    BENCH_ARMS.map((arm) => [arm, dryRunArm(manifest, arm, dryOpts("/tmp/bench-arm-proj"))]),
  );
  const shared = (arm: (typeof BENCH_ARMS)[number]) =>
    byArm.get(arm)!.tools.filter((t) => t.name === "write_file" || t.name === "read_file");
  const first = JSON.stringify(shared("skott"));
  for (const arm of BENCH_ARMS) {
    assert.equal(JSON.stringify(shared(arm)), first, `${arm} shared schemas must be identical`);
  }
  const mcp = (arm: "skott" | "rt") =>
    byArm.get(arm)!.tools.filter((t) => t.name.startsWith("skott_"));
  assert.equal(
    JSON.stringify(mcp("skott")),
    JSON.stringify(mcp("rt")),
    "skott/rt MCP tools identical",
  );
  assert.equal(mcp("skott").length, 9, "the MCP surface is the 9 protocol tools");
});

test("AC1: dry-run tool lists equal the committed expected-differences table", async () => {
  const manifest = await committedManifest();
  const url = new URL("./fixtures/expected-arm-differences.json", import.meta.url);
  const table = JSON.parse(await readFile(url, "utf8")) as {
    sharedTools: string[];
    arms: Record<
      string,
      {
        tools: string[];
        verifierTools: string[];
        sandboxArgvTargets: Record<string, string>;
      }
    >;
  };
  const computed: Record<
    string,
    { tools: string[]; verifierTools: string[]; sandboxArgvTargets: Record<string, string> }
  > = {};
  for (const arm of BENCH_ARMS) {
    const run = dryRunArm(manifest, arm, dryOpts("/tmp/bench-arm-proj"));
    // argv leg: the fixture names, per dry-run argv key, the exact
    // executed target/binary substring that key's argv must carry.
    const fixtureTargets = table.arms[arm]!.sandboxArgvTargets;
    assert.deepEqual(
      Object.keys(run.sandboxArgv).sort(),
      Object.keys(fixtureTargets).sort(),
      `${arm} dry-run argv keys must equal the fixture argv leg`,
    );
    for (const [key, needle] of Object.entries(fixtureTargets)) {
      assert.ok(
        run.sandboxArgv[key]!.join(" ").includes(needle),
        `${arm}/${key} argv must carry ${needle}: ${run.sandboxArgv[key]!.join(" ")}`,
      );
    }
    computed[arm] = {
      tools: run.tools.map((t) => t.name).sort(),
      verifierTools: [...ARM_VERIFIER_TOOLS[arm]].sort(),
      sandboxArgvTargets: fixtureTargets,
    };
    const sharedNames = run.tools
      .map((t) => t.name)
      .filter((n) => n === "write_file" || n === "read_file")
      .sort();
    assert.deepEqual(sharedNames, [...table.sharedTools].sort(), `${arm} shared tools`);
  }
  assert.deepEqual(computed, table.arms, "dry-run diff must equal the expected-differences table");
  const text = formatDryRun(BENCH_ARMS.map((arm) => dryRunArm(manifest, arm, dryOpts("/tmp/p"))));
  for (const arm of BENCH_ARMS) assert.match(text, new RegExp(`arm: ${arm}`));
  assert.match(text, /sandbox argv \(verus_check\)/);
  assert.match(text, /sandbox argv \(compile_raw\)/);
});

test("AC1: sandbox argv per arm carries identical bwrap flags; verus binds z3+verus read-only, others see no verus paths", async () => {
  const manifest = await committedManifest();
  for (const arm of BENCH_ARMS) {
    const run = dryRunArm(manifest, arm, dryOpts("/tmp/bench-arm-proj"));
    for (const [tool, argv] of Object.entries(run.sandboxArgv)) {
      for (const flag of BWRAP_FLAGS) {
        assert.ok(
          argv.includes(flag),
          `${arm}/${tool} argv must contain ${flag}: ${argv.join(" ")}`,
        );
      }
      const joined = argv.join(" ");
      if (arm === "verus") {
        assert.ok(joined.includes(manifest.paths.z3Binary), "verus argv binds z3");
        assert.ok(joined.includes(manifest.paths.verusBinary), "verus argv binds verus binary");
        const z3Bind = argv.findIndex(
          (v, i) => v === "--ro-bind" && argv[i + 1] === manifest.paths.z3Binary,
        );
        assert.ok(z3Bind >= 0, "z3 is bound read-only (--ro-bind)");
        assert.ok(
          joined.includes(manifest.paths.verusRustupHome),
          "verus arm sees verus toolchain root",
        );
        assert.ok(
          !joined.includes(manifest.paths.rattleRustupHome),
          "verus arm must not see rattle roots",
        );
      } else {
        assert.ok(!joined.includes("verus"), `${arm}/${tool} argv must not mention verus paths`);
        assert.ok(!joined.includes(manifest.paths.z3Binary), `${arm} must not bind z3`);
        assert.ok(
          joined.includes(manifest.paths.rattleRustupHome),
          `${arm} sees rattle toolchain root`,
        );
      }
    }
  }
  // buildArmSandboxSpec is the single spec builder: dry-run argv equals buildSandboxArgv(spec).
  const spec: RunSpec = buildArmSandboxSpec(manifest, "verus", {
    projectRoot: "/tmp/bench-arm-proj",
  });
  const dry = dryRunArm(manifest, "verus", { projectRoot: "/tmp/bench-arm-proj" });
  assert.deepEqual(dry.sandboxArgv["verus_check"], buildSandboxArgv(spec));
  assert.equal(spec.actor, "bench");
});

test("AC1: dry-run argv for compiler arms equals the executor's adapter argv (derived, never divergent)", async () => {
  const manifest = await committedManifest();
  const projectRoot = "/tmp/bench-arm-proj";
  // The exact opts the executor builds (compilerOpts in harness.ts):
  // adapter opts + bench actor + arm toolchain env.
  const executedOpts = (arm: (typeof BENCH_ARMS)[number]) => ({
    ...dryCompiler(projectRoot),
    actor: "bench" as const,
    env: armToolchainEnv(manifest, arm),
  });
  for (const arm of ["skott", "rt", "rattle-nomcp"] as const) {
    const dry = dryRunArm(manifest, arm, dryOpts(projectRoot));
    const sourcePath = "main.rt";
    assert.deepEqual(
      dry.sandboxArgv[arm === "rattle-nomcp" ? "compile_raw" : "skott_check"],
      buildCheckSandboxArgvForSource(executedOpts(arm), sourcePath, "proved"),
      `${arm} dry-run argv must equal checkSources/buildSource argv`,
    );
    assert.deepEqual(
      dry.sandboxArgv[arm === "rattle-nomcp" ? "compile_raw_unproved" : "skott_check_unproved"],
      buildCheckSandboxArgvForSource(executedOpts(arm), sourcePath, "unproved"),
    );
    if (arm !== "rattle-nomcp") {
      assert.deepEqual(
        dry.sandboxArgv["skott_build"],
        buildCheckSandboxArgvForSource(executedOpts(arm), sourcePath, "proved"),
      );
    }
  }
  // Without compiler opts there is no honest argv: refuse, never substitute a bazel spec.
  assert.throws(
    () => dryRunArm(manifest, "skott", { projectRoot }),
    /compiler options are required/,
  );
});

test("AC1 executor: unwired MCP read/job tools throw ToolNotWiredError (fail fast), injected executor serves them", async () => {
  const manifest = await committedManifest();
  const root = await mkdtemp(join(tmpdir(), "bench-mcp-"));
  const bare = createDefaultToolExecutor({ manifest });
  for (const toolName of [
    "skott_get_job",
    "skott_lookup_contract",
    "skott_lookup_lemma",
    "skott_pending_proofs",
    "skott_translate",
    "skott_audit_proof",
    "skott_explain_syntax",
  ]) {
    await assert.rejects(
      () => bare.execute({ arm: "skott", projectRoot: root, manifest, toolName, args: {} }),
      (err: unknown) => err instanceof ToolNotWiredError && err.toolName === toolName,
      `${toolName} must fail fast unwired`,
    );
  }
  const wired = createDefaultToolExecutor({
    manifest,
    mcpToolExecutor: async (toolName) => `served:${toolName}`,
  });
  assert.equal(
    await wired.execute({
      arm: "rt",
      projectRoot: root,
      manifest,
      toolName: "skott_lookup_lemma",
      args: {},
    }),
    "served:skott_lookup_lemma",
  );
});

test("AC1 confinement: write/read inside the root work; .., absolute and symlink escapes are refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "bench-confinement-"));
  const outside = await mkdtemp(join(tmpdir(), "bench-outside-"));
  const manifest = await committedManifest();
  const executor = createDefaultToolExecutor({ manifest });
  const exec = async (toolName: string, args: unknown) =>
    executor.execute({ arm: "skott", projectRoot: root, manifest, toolName, args });

  const written = JSON.parse(
    await exec("write_file", { path: "src/main.skott", content: "fn main() {}\n" }),
  ) as Record<string, unknown>;
  assert.equal(written.ok, true);
  assert.equal(await readFile(join(root, "src/main.skott"), "utf8"), "fn main() {}\n");
  const read = JSON.parse(await exec("read_file", { path: "src/main.skott" })) as Record<
    string,
    unknown
  >;
  assert.equal(read.content, "fn main() {}\n");

  for (const bad of ["../escape.txt", "src/../../escape.txt", "/etc/passwd", ""]) {
    const out = JSON.parse(await exec("write_file", { path: bad, content: "x" })) as Record<
      string,
      unknown
    >;
    assert.ok(
      typeof out.error === "string",
      `write ${JSON.stringify(bad)} must be refused: ${JSON.stringify(out)}`,
    );
    assert.throws(() => confineProjectPath(root, bad), Error, `confine ${JSON.stringify(bad)}`);
  }
  // Symlink inside the project pointing outside: realpath escape refused.
  await symlink(outside, join(root, "linkdir"));
  const esc = JSON.parse(
    await exec("write_file", { path: "linkdir/evil.txt", content: "x" }),
  ) as Record<string, unknown>;
  assert.ok(typeof esc.error === "string", "symlink escape write must be refused");
  const escRead = JSON.parse(await exec("read_file", { path: "linkdir/evil.txt" })) as Record<
    string,
    unknown
  >;
  assert.ok(typeof escRead.error === "string", "symlink escape read must be refused");
  // Oversized write refused.
  const big = JSON.parse(
    await exec("write_file", { path: "big.txt", content: "x".repeat(300_000) }),
  ) as Record<string, unknown>;
  assert.ok(typeof big.error === "string", "oversized write must be refused");
});

test("AC1 executor: verus_check runs through the injected sandbox runner with the arm spec (raw output returned)", async () => {
  const manifest = await committedManifest();
  const root = await mkdtemp(join(tmpdir(), "bench-verus-"));
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src/main.rs"), "fn main() {}\n");
  const seen: RunSpec[] = [];
  const executor = createDefaultToolExecutor({
    manifest,
    sandboxRunner: async (spec: RunSpec) => {
      seen.push(spec);
      return { exitCode: 0, stdout: "verus: verified 1 functions\n", stderr: "" };
    },
  });
  const out = await executor.execute({
    arm: "verus",
    projectRoot: root,
    manifest,
    toolName: "verus_check",
    args: { paths: ["src/main.rs"] },
  });
  assert.match(out, /verified 1 functions/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.argv[0], manifest.paths.verusBinary);
  assert.ok((seen[0]!.readOnlyBinds ?? []).includes(manifest.paths.z3Binary), "z3 bound read-only");
  assert.equal(seen[0]!.actor, "bench");
});
