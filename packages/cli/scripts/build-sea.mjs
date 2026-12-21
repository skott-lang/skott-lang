#!/usr/bin/env node
/**
 * Node SEA builder (E02-S10 AC2). Usage:
 *   node scripts/build-sea.mjs --target linux-x64|darwin-arm64
 *       [--node <path-to-node-binary>] [--postject <path-to-postject-cli.js>]
 *       [--main <skott.cjs>] [--out <dir>]
 *
 * Builds the single-executable application from the CJS bundle
 * (`dist/skott.cjs`, no top-level await) with the given Node binary:
 * generates the SEA blob (`node --experimental-sea-config`), copies
 * the Node binary, injects the blob with the exact-pinned postject
 * (sentinel fuse `NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2`
 * on Linux; `--macho-segment-name NODE_SEA` on macOS), and on macOS
 * re-signs ad-hoc (`codesign --sign -`) after removing the original
 * signature. Finally it SMOKES the result: `<out>/skott version
 * --json` must run (and `codesign -v` must pass on macOS) or this
 * script exits non-zero.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SENTINEL_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, "..");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (
      arg === "--target" ||
      arg === "--node" ||
      arg === "--postject" ||
      arg === "--main" ||
      arg === "--out"
    ) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--"))
        throw new Error(`[sea] ${arg} requires a value`);
      out[arg.slice(2)] = value;
      i++;
    } else {
      throw new Error(`[sea] unknown argument ${arg}`);
    }
  }
  return out;
}

function run(file, args, label) {
  try {
    return execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const stderr =
      error && typeof error === "object" && "stderr" in error ? String(error.stderr ?? "") : "";
    const stdout =
      error && typeof error === "object" && "stdout" in error ? String(error.stdout ?? "") : "";
    throw new Error(
      `[sea] ${label} failed: ${file} ${args.join(" ")}\nstdout: ${stdout}\nstderr: ${stderr}`,
    );
  }
}

/**
 * The one Node pin (`.nvmrc` at the repo root, e.g. `22.23.3`). The
 * SEA is built from a copy of the resolved Node binary, so an
 * off-pin host Node would silently produce an off-pin executable:
 * refuse unless `node --version` of the resolved binary equals the
 * pin exactly (cap E02-S10: print-and-accept is not enforcement).
 */
function pinnedNodeVersion() {
  const nvmrcPath = join(pkgRoot, "..", "..", ".nvmrc");
  let raw;
  try {
    raw = readFileSync(nvmrcPath, "utf8");
  } catch (error) {
    throw new Error(
      `[sea] cannot read the Node pin at ${nvmrcPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const pin = raw.trim().replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(pin)) {
    throw new Error(
      `[sea] .nvmrc pin ${JSON.stringify(raw.trim())} is not an exact x.y.z version; refusing to build an off-pin SEA`,
    );
  }
  return `v${pin}`;
}

function defaultPostjectCli() {
  const candidates = [
    join(pkgRoot, "node_modules", "postject", "dist", "cli.js"),
    join(pkgRoot, "..", "..", "node_modules", "postject", "dist", "cli.js"),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error(
    `[sea] postject cli.js not found (looked in: ${candidates.join(", ")}); run pnpm install first`,
  );
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const target = args.target;
  if (target !== "linux-x64" && target !== "darwin-arm64") {
    throw new Error("[sea] --target must be linux-x64 or darwin-arm64");
  }
  const wantPlatform = target === "linux-x64" ? "linux" : "darwin";
  const wantArch = target === "linux-x64" ? "x64" : "arm64";
  if (process.platform !== wantPlatform || process.arch !== wantArch) {
    throw new Error(
      `[sea] target ${target} must be built on a ${wantPlatform}-${wantArch} host (this host: ${process.platform}-${process.arch}); SEA injection uses a copy of the host Node binary`,
    );
  }
  const nodeBin = resolve(args.node ?? process.execPath);
  if (!existsSync(nodeBin)) throw new Error(`[sea] node binary not found: ${nodeBin}`);
  const mainCjs = resolve(args.main ?? join(pkgRoot, "dist", "skott.cjs"));
  if (!existsSync(mainCjs))
    throw new Error(`[sea] SEA main not found: ${mainCjs} (run the bundle first)`);
  const postjectCli = resolve(args.postject ?? defaultPostjectCli());
  if (!existsSync(postjectCli)) throw new Error(`[sea] postject cli not found: ${postjectCli}`);
  const outDir = resolve(args.out ?? join(pkgRoot, "dist", "sea", target));
  mkdirSync(outDir, { recursive: true });
  const outBin = join(outDir, "skott");
  const blobPath = join(outDir, "sea-prep.blob");
  const configPath = join(outDir, "sea-config.json");

  const nodeVersion = run(nodeBin, ["--version"], "node --version").trim();
  console.log(`[sea] target=${target} node=${nodeVersion} (${nodeBin}) main=${mainCjs}`);
  const expectedNodeVersion = pinnedNodeVersion();
  if (nodeVersion !== expectedNodeVersion) {
    throw new Error(
      `[sea] Node version pin mismatch: resolved node is ${nodeVersion} (${nodeBin}) but .nvmrc pins ${expectedNodeVersion}; refusing to build an off-pin SEA — fetch the pinned Node ${expectedNodeVersion} binary (see docs/gates/M1-sea.md) and pass it with --node`,
    );
  }

  writeFileSync(
    configPath,
    `${JSON.stringify(
      {
        main: mainCjs,
        output: blobPath,
        disableExperimentalSEAWarning: true,
        useSnapshot: false,
        useCodeCache: false,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  run(nodeBin, ["--experimental-sea-config", configPath], "SEA blob generation");
  if (!existsSync(blobPath)) throw new Error(`[sea] SEA blob was not produced: ${blobPath}`);

  copyFileSync(nodeBin, outBin);
  execFileSync("chmod", ["+x", outBin]);

  if (wantPlatform === "darwin") {
    run("codesign", ["--remove-signature", outBin], "codesign --remove-signature");
    // Node 22.23's SEA runtime looks up the Mach-O section
    // `__NODE_SEA_BLOB` in segment `NODE_SEA`; postject derives the
    // section name as `__<resource-name>`, so the resource must be
    // named NODE_SEA_BLOB (with alpha.6's default NODE_SEA the
    // section is __NODE_SEA and the SEA binary segfaults in
    // BlobDeserializer — verified empirically on Node v22.23.3).
    // `--sentinel-fuse` is also required: alpha.6 otherwise looks
    // for the legacy POSTJECT_SENTINEL_... string, while Node
    // binaries carry NODE_SEA_FUSE_fce680ab... (verified).
    run(
      nodeBin,
      [
        postjectCli,
        outBin,
        "NODE_SEA_BLOB",
        blobPath,
        "--macho-segment-name",
        "NODE_SEA",
        "--sentinel-fuse",
        SENTINEL_FUSE,
      ],
      "postject (darwin)",
    );
    run("codesign", ["--sign", "-", outBin], "codesign --sign - (ad-hoc)");
    run("codesign", ["-v", outBin], "codesign -v");
    console.log("[sea] codesign -v: ok (ad-hoc signature valid)");
  } else {
    run(
      nodeBin,
      [postjectCli, outBin, "NODE_SEA", blobPath, "--sentinel-fuse", SENTINEL_FUSE],
      "postject (linux, sentinel fuse)",
    );
  }

  const versionOut = run(outBin, ["version", "--json"], "SEA smoke: skott version --json");
  let parsed;
  try {
    parsed = JSON.parse(versionOut.trim());
  } catch (error) {
    console.error(`[sea] smoke output did not parse as JSON: ${versionOut}`);
    throw error;
  }
  if (
    typeof parsed.version !== "string" ||
    parsed.version.length === 0 ||
    parsed.schemaVersion !== 1
  ) {
    throw new Error(`[sea] smoke output has unexpected shape: ${versionOut}`);
  }
  const cjsBytes = readFileSync(mainCjs, "utf8");
  console.log(
    `[sea] smoke ok: ${outBin} version --json -> ${versionOut.trim()} (bundle ${cjsBytes.length} bytes)`,
  );
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
