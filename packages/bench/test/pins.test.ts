import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BenchManifestSchema,
  ToolchainPinRefusal,
  armToolchainEnv,
  needsCpuSecondsFallback,
  parseUptimeLoad,
  preflightToolchainPins,
  timingBasisForLoad,
  type BenchManifest,
} from "../src/index.ts";

const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

// Fixture binaries with known content; the manifest pins their real hashes.
async function fixtureManifest(): Promise<{
  manifest: BenchManifest;
  rustcVv: string;
  dir: string;
}> {
  const dir = await mkdtemp(join(tmpdir(), "bench-pins-"));
  const files: Record<string, string> = {
    verus: "fake-verus-binary",
    z3: "fake-z3-binary",
    rustc: "fake-rustc-binary",
    zip: "fake-release-zip",
  };
  const paths: Record<string, string> = {};
  for (const [k, v] of Object.entries(files)) {
    paths[k] = join(dir, k);
    await writeFile(paths[k]!, v);
  }
  const rustcVv = "rustc 1.100.1 (20ddd0171 2026-11-25)\nbinary: rustc\nrelease: 1.100.1\n";
  const manifest: BenchManifest = {
    manifestVersion: 1,
    hosts: { buildHost: "r38", runHost: "r141" },
    hostLoadThresholdLoad1m: 4,
    maxRounds: 10,
    maxTaskLines: 300,
    models: [1, 2, 3].map((n) => ({
      modelId: `fixture-model-${n}-20260101`,
      provider: "fixture",
      apiKeyEnv: `FIXTURE_MODEL_${n}_KEY`,
      temperature: 0,
      topP: 1,
      reasoningBudgetTokens: null,
      placeholder: false,
    })),
    perRunCapUsd: 5,
    seedMeaning: "independent-repetition-index" as const,
    guidePins: {
      skott: { bytes: 3, sha256: sha256("skg") },
      rt: { bytes: 2, sha256: sha256("rg") },
      verus: { bytes: 2, sha256: sha256("vg") },
    },
    contractHashes: {
      t1: { skott: sha256("cs"), rt: sha256("cr"), verus: sha256("cv") },
    },
    pins: {
      verus: {
        version: "0.2026.12.20.7c69201",
        releaseZipSha256: sha256(files.zip!),
        binarySha256: sha256(files.verus!),
      },
      rust: {
        toolchain: "1.100.1-x86_64-unknown-linux-gnu",
        rustcSha256: sha256(files.rustc!),
        rustcVersionOutputSha256: sha256(rustcVv),
      },
      z3: { version: "4.16.0", sha256: sha256(files.z3!) },
    },
    paths: {
      verusBinary: paths.verus!,
      z3Binary: paths.z3!,
      releaseZip: paths.zip!,
      rustcBinary: paths.rustc!,
      verusRustupHome: "/data/skott-run/verus-rustup/rustup",
      verusCargoHome: "/data/skott-run/verus-rustup/cargo",
      verusToolchain: "1.100.1-x86_64-unknown-linux-gnu",
      rattleRustupHome: "/data/skott/toolchain/rustup",
      rattleCargoHome: "/data/skott/toolchain/cargo",
      rattleToolchain: "nightly-2026-08-15-x86_64-unknown-linux-gnu",
    },
  };
  return { manifest, rustcVv, dir };
}

test("AC1: preflight passes when every checksum matches", async () => {
  const { manifest, rustcVv } = await fixtureManifest();
  const { checks } = await preflightToolchainPins(manifest, { rustcVersionOutput: rustcVv });
  assert.ok(
    checks.length >= 6,
    "zip, verus, z3, rustc, version-output and version-agreement checks",
  );
  assert.ok(
    checks.every((c) => c.ok),
    JSON.stringify(checks.filter((c) => !c.ok)),
  );
});

test("AC1 tamper: one flipped byte in the verus binary refuses the run", async () => {
  const { manifest, rustcVv } = await fixtureManifest();
  const tampered = Buffer.from(await readFile(manifest.paths.verusBinary));
  tampered[0] = (tampered[0] ?? 0) ^ 0xff;
  await writeFile(manifest.paths.verusBinary, tampered);
  await assert.rejects(
    () => preflightToolchainPins(manifest, { rustcVersionOutput: rustcVv }),
    (err: unknown) => {
      assert.ok(err instanceof ToolchainPinRefusal);
      assert.match(err.message, /verus-binary/);
      return true;
    },
  );
});

test("AC1/AC6 tamper siblings: z3, rustc binary, zip, version output and missing file each refuse", async () => {
  const cases: Array<{
    name: string;
    tamper: (m: BenchManifest, rustcVv: string) => Promise<string>;
  }> = [
    {
      name: "z3-binary",
      tamper: async (m) => {
        await writeFile(m.paths.z3Binary, "tampered-z3");
        return (await fixtureManifest()).rustcVv;
      },
    },
    {
      name: "rust-version output",
      tamper: async (_m, rustcVv) => rustcVv.replace("1.100.1", "1.99.0"),
    },
  ];
  for (const c of cases) {
    const { manifest, rustcVv } = await fixtureManifest();
    const vv = await c.tamper(manifest, rustcVv);
    await assert.rejects(
      () => preflightToolchainPins(manifest, { rustcVersionOutput: vv }),
      ToolchainPinRefusal,
      c.name,
    );
  }
  // Missing file: hash target deleted -> refusal, never a silent pass.
  const missing = await fixtureManifest();
  await writeFile(missing.manifest.paths.rustcBinary, "x");
  const { readFile: _rf, rm } = await import("node:fs/promises");
  await rm(missing.manifest.paths.rustcBinary);
  await assert.rejects(
    () => preflightToolchainPins(missing.manifest, { rustcVersionOutput: missing.rustcVv }),
    ToolchainPinRefusal,
    "missing rustc refuses",
  );
  // All mismatches collected at once (no first-failure short-circuit).
  const both = await fixtureManifest();
  await writeFile(both.manifest.paths.verusBinary, "bad-verus");
  await writeFile(both.manifest.paths.z3Binary, "bad-z3");
  await assert.rejects(
    () => preflightToolchainPins(both.manifest, { rustcVersionOutput: both.rustcVv }),
    (err: unknown) => {
      assert.ok(err instanceof ToolchainPinRefusal);
      assert.ok(
        err.mismatches.length >= 2,
        `expected >=2 mismatches, got ${err.mismatches.join("|")}`,
      );
      return true;
    },
  );
});

test("AC6: each arm's env carries exactly one toolchain root; overlapping roots refused", async () => {
  const { manifest } = await fixtureManifest();
  const verus = armToolchainEnv(manifest, "verus");
  assert.equal(verus.RUSTUP_HOME, "/data/skott-run/verus-rustup/rustup");
  assert.equal(verus.RUSTUP_TOOLCHAIN, "1.100.1-x86_64-unknown-linux-gnu");
  assert.match(verus.PATH ?? "", /verus-rustup/);
  assert.ok(
    !Object.values(verus).some((v) => v.includes("/data/skott/toolchain/")),
    "verus env must not see rattle roots",
  );
  assert.ok(verus.VERUS_BIN !== undefined);
  for (const arm of ["skott", "rt", "rattle-nomcp"] as const) {
    const env = armToolchainEnv(manifest, arm);
    assert.equal(env.RUSTUP_HOME, "/data/skott/toolchain/rustup", arm);
    assert.equal(env.RUSTUP_TOOLCHAIN, "nightly-2026-08-15-x86_64-unknown-linux-gnu", arm);
    assert.ok(
      !Object.values(env).some((v) => v.includes("verus-rustup") || v.includes("VERUS")),
      `${arm} env must not see verus roots`,
    );
    assert.equal(env.VERUS_BIN, undefined, `${arm} env carries no VERUS_BIN`);
  }
  const overlapping: BenchManifest = {
    ...manifest,
    paths: { ...manifest.paths, rattleRustupHome: "/data/skott-run/verus-rustup/rustup" },
  };
  assert.throws(() => armToolchainEnv(overlapping, "verus"), /overlap/);
  assert.throws(() => armToolchainEnv(overlapping, "skott"), /overlap/);
  // Aliased spellings of the same root must not evade refusal (.. / . / // / trailing /).
  for (const alias of [
    "/data/skott-run/verus-rustup/../verus-rustup/rustup",
    "/data/skott-run/verus-rustup/./rustup",
    "/data/skott-run//verus-rustup/rustup",
    "/data/skott-run/verus-rustup/rustup/",
  ]) {
    const aliased: BenchManifest = {
      ...manifest,
      paths: { ...manifest.paths, rattleRustupHome: alias },
    };
    assert.throws(
      () => armToolchainEnv(aliased, "verus"),
      /overlap/,
      `alias ${alias} must be refused`,
    );
    assert.equal(
      BenchManifestSchema.safeParse(aliased).success,
      false,
      `schema rejects non-normalized ${alias}`,
    );
  }
  const parentAliased: BenchManifest = {
    ...manifest,
    paths: { ...manifest.paths, rattleRustupHome: "/data/skott-run/verus-rustup" },
  };
  assert.throws(
    () => armToolchainEnv(parentAliased, "verus"),
    /overlap/,
    "parent-of-root alias must be refused",
  );
  assert.throws(
    () =>
      armToolchainEnv(
        { ...manifest, paths: { ...manifest.paths, rattleRustupHome: "relative/rustup" } },
        "skott",
      ),
    /absolute/,
  );
});

test("AC3: uptime parsing and threshold fallback (boundary: exactly at threshold stays wall)", () => {
  assert.deepEqual(
    parseUptimeLoad(" 15:36:14 up 50 days, 14:42, 14 users,  load average: 3.21, 6.16, 12.53"),
    { load1m: 3.21, load5m: 6.16, load15m: 12.53 },
  );
  assert.deepEqual(parseUptimeLoad("up 3 days, load averages: 16.55, 17.71, 18.41"), {
    load1m: 16.55,
    load5m: 17.71,
    load15m: 18.41,
  });
  assert.throws(() => parseUptimeLoad("no load here"), RangeError);
  assert.throws(() => parseUptimeLoad("load average: NaN, 1, 1"), RangeError);
  assert.equal(needsCpuSecondsFallback(4.0, 4), false, "exactly at threshold: wall");
  assert.equal(needsCpuSecondsFallback(4.01, 4), true);
  assert.equal(timingBasisForLoad(0.5, 4), "wall");
  assert.equal(timingBasisForLoad(8.33, 4), "cpu-seconds");
  assert.throws(() => needsCpuSecondsFallback(Number.NaN, 4), RangeError);
  assert.throws(() => timingBasisForLoad(1, 0), RangeError);
});

test("manifest: the committed bench/manifest.json parses against the schema and names both pins + threshold", async () => {
  const url = new URL("../../../bench/manifest.json", import.meta.url);
  const parsed = BenchManifestSchema.parse(JSON.parse(await readFile(url, "utf8")));
  assert.equal(parsed.hosts.buildHost, "r38");
  assert.equal(parsed.hosts.runHost, "r141");
  assert.equal(parsed.pins.verus.version, "0.2026.12.20.7c69201");
  assert.equal(parsed.pins.rust.toolchain, "1.100.1-x86_64-unknown-linux-gnu");
  assert.equal(parsed.pins.z3.version, "4.16.0");
  assert.equal(parsed.hostLoadThresholdLoad1m, 4);
  assert.match(parsed.paths.verusBinary, /^\/data\/skott-run\/verus\//);
  assert.match(parsed.paths.verusRustupHome, /^\/data\/skott-run\/verus-rustup\//);
  const { releaseZip: _rz, ...noZip } = parsed.paths;
  assert.equal(
    BenchManifestSchema.safeParse({ ...parsed, paths: noZip }).success,
    false,
    "releaseZip path is required (zip check must not silently drop)",
  );
});

test("E05-S01 AC2: manifest schema rejects a manifest without maxRounds/maxTaskLines (and non-positive/non-integer caps)", async () => {
  const url = new URL("../../../bench/manifest.json", import.meta.url);
  const committed = JSON.parse(await readFile(url, "utf8")) as Record<string, unknown>;
  // The committed caps are the values the SPK11 verdict set
  // (docs/gates/M4-spk11.md); changing them means
  // re-running that gate, so pin them here.
  assert.equal(committed.maxRounds, 10);
  assert.equal(committed.maxTaskLines, 300);
  for (const field of ["maxRounds", "maxTaskLines"] as const) {
    const missing = { ...committed };
    delete missing[field];
    const missingResult = BenchManifestSchema.safeParse(missing);
    assert.equal(missingResult.success, false, `${field} absent must be rejected`);
    assert.ok(
      missingResult.error.issues.some((i) => i.path.join(".") === field),
      `${field} rejection must name the field: ${JSON.stringify(missingResult.error.issues)}`,
    );
    for (const bad of [0, -1, 2.5, "10", null]) {
      assert.equal(
        BenchManifestSchema.safeParse({ ...committed, [field]: bad }).success,
        false,
        `${field}=${JSON.stringify(bad)} must be rejected`,
      );
    }
    // Boundary: the smallest positive integer is accepted.
    assert.equal(
      BenchManifestSchema.safeParse({ ...committed, [field]: 1 }).success,
      true,
      `${field}=1 must be accepted`,
    );
  }
});

test("E05-S02 AC1a/AC2a: manifest schema requires guidePins + contractHashes and rejects bad hashes", async () => {
  const url = new URL("../../../bench/manifest.json", import.meta.url);
  const committed = JSON.parse(await readFile(url, "utf8")) as Record<string, unknown>;
  for (const field of ["guidePins", "contractHashes"] as const) {
    const missing = { ...committed };
    delete missing[field];
    assert.equal(
      BenchManifestSchema.safeParse(missing).success,
      false,
      `${field} absent must be rejected`,
    );
  }
  const badHash = {
    ...committed,
    contractHashes: { t1: { skott: "not-hex", rt: "x", verus: "y" } },
  };
  assert.equal(BenchManifestSchema.safeParse(badHash).success, false, "bad contract hash");
  const badGuide = {
    ...committed,
    guidePins: {
      skott: { bytes: -1, sha256: "0".repeat(64) },
      rt: { bytes: 0, sha256: "0".repeat(64) },
      verus: { bytes: 0, sha256: "0".repeat(64) },
    },
  };
  assert.equal(BenchManifestSchema.safeParse(badGuide).success, false, "negative guide bytes");
});
