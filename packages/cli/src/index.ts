#!/usr/bin/env node
/** `skott` CLI entry point: argv -> core services (actor "cli" defaulted by the parser only). */
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { buildCheckSandboxArgv, compilerCacheDir, FIRST_BUILD_MESSAGE, sanitizedCrateName } from "@skott-lang/compiler-adapter";
import type { SourceInput } from "@skott-lang/compiler-adapter";
import {
  auditRefusalRecord,
  authorize,
  buildSandboxArgv,
  defaultGateSeams,
  SandboxRefusal,
  type GateSeams,
} from "@skott-lang/policy-sandbox";
import { USAGE, UsageError, parseArgv, unsafeScopeError, type ParsedArgs } from "./argv.ts";
import { coreCheck, coreSetup } from "./core.ts";
import { runDoctorCommand } from "./doctor.ts";
import { readCompilerPin, readRemoteCpuset } from "./pin.ts";

export const PACKAGE_NAME = "@skott-lang/cli" as const;
export const SKOTT_VERSION = "0.1.0" as const;

export interface MainSeams {
  gate?: GateSeams;
  stdinIsTTY?: boolean;
  env?: Record<string, string | undefined>;
  cwd?: string;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
}

const MAX_SOURCE_BYTES = 10 * 1024 * 1024;

function readSources(paths: string[], root: string): SourceInput[] {
  return paths.map((p) => {
    const abs = resolve(root, p);
    // Current-project scope (AC5a): a source outside the project root
    // (absolute path elsewhere, or `../` escape) is a usage error
    // exit 2, never read — under --unsafe-no-sandbox or otherwise.
    const rel = relative(root, abs);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new UsageError(`source ${p} is outside the project root ${root}`);
    }
    let content: string;
    try {
      content = readFileSync(abs, "utf8");
    } catch (error) {
      console.error(`[cli.check] reading ${p} failed`, error);
      throw new UsageError(`cannot read source ${p}`);
    }
    if (content.length > MAX_SOURCE_BYTES) throw new UsageError(`source ${p} exceeds ${MAX_SOURCE_BYTES} bytes`);
    return { path: p, content };
  });
}

async function runCheckOrBuild(parsed: ParsedArgs, seams: MainSeams): Promise<number> {
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const root = seams.cwd ?? process.cwd();
  const env = seams.env ?? process.env;
  const gate = seams.gate ?? defaultGateSeams();
  // A parsed --remote is consumed here, never ignored: remote mode is
  // out of INTERIM-UNSAFE scope (and not implemented at M1), so any
  // check/build naming a remote host is refused audited — exit 4 with
  // the unsafe flag (AC5a/d), exit 3 without it — before any prompt
  // or spawn, instead of silently running locally unsandboxed.
  if (parsed.remote !== null) {
    const spec = {
      command: parsed.command,
      argv: [env.SKOTT_BAZEL ?? "bazel", "build"],
      projectRoot: root,
      actor: parsed.actor,
      ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
      remote: true,
    };
    try {
      authorize(spec, gate);
    } catch (error) {
      if (error instanceof SandboxRefusal) {
        writeErr(error.message);
        return error.exitCode;
      }
      console.error("[cli] remote refusal failed", error);
      return parsed.unsafeNoSandbox ? 4 : 3;
    }
    // authorize() allowed it (only possible without the unsafe flag on
    // a future sandbox host): remote dispatch does not exist at M1.
    auditRefusalRecord(spec, gate);
    writeErr(`--remote ${parsed.remote}: remote mode lands in a later epic; refusing a silent local run`);
    return parsed.unsafeNoSandbox ? 4 : 3;
  }
  const scope = unsafeScopeError(parsed);
  if (scope !== null) {
    try {
      authorize(
        {
          command: parsed.command,
          argv: [env.SKOTT_BAZEL ?? "bazel", "build"],
          projectRoot: root,
          actor: parsed.actor,
          unsafeNoSandbox: true,
        },
        gate,
      );
    } catch (error) {
      if (error instanceof SandboxRefusal) {
        writeErr(error.message);
        return error.exitCode;
      }
      console.error("[cli] scope refusal failed", error);
      return 4;
    }
    // authorize() unexpectedly allowed an out-of-scope command:
    // refuse audited rather than proceeding.
    auditRefusalRecord(
      {
        command: parsed.command,
        argv: [env.SKOTT_BAZEL ?? "bazel", "build"],
        projectRoot: root,
        actor: parsed.actor,
        unsafeNoSandbox: true,
      },
      gate,
    );
    writeErr(scope);
    return 4;
  }
  const compilerTree = env.SKOTT_COMPILER_TREE;
  const bazelPath = env.SKOTT_BAZEL ?? "bazel";
  const outputUserRoot = env.SKOTT_OUTPUT_USER_ROOT ?? join(root, ".skott", "bazel-root");
  if (compilerTree === undefined || parsed.paths.length === 0) {
    auditRefusalRecord(
      {
        command: parsed.command,
        argv: [bazelPath, "build"],
        projectRoot: root,
        actor: parsed.actor,
        ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
      },
      gate,
    );
    writeErr(
      compilerTree === undefined
        ? `${parsed.command}: no compiler tree configured (SKOTT_COMPILER_TREE); no working sandbox on this host either — run \`skott doctor\`, then pass --unsafe-no-sandbox for an interim unsandboxed ${parsed.command}`
        : `${parsed.command}: no source paths given (usage: skott ${parsed.command} <file.rt|file.rs...>)`,
    );
    return 3;
  }
  let pin;
  try {
    pin = readCompilerPin(root);
  } catch (error) {
    console.error("[cli.check] pin read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid compiler pin");
    return 2;
  }
  let sources: SourceInput[];
  try {
    sources = readSources(parsed.paths, root);
  } catch (error) {
    if (error instanceof UsageError) {
      writeErr(error.message);
      return 2;
    }
    console.error("[cli.check] source read failed", error);
    writeErr("cannot read sources; see stderr log");
    return 2;
  }
  let cpuset: string | null = null;
  try {
    cpuset = readRemoteCpuset(root);
  } catch (error) {
    console.error("[cli.check] [remote].cpuset read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid [remote].cpuset");
    return 2;
  }
  const checkCompilerOpts = {
    rev: pin.rev,
    compilerTree,
    bazelPath,
    outputUserRoot,
    projectRoot: root,
    ...(cpuset !== null ? { cpuset } : {}),
    ...(env.BAZELISK_HOME !== undefined ? { bazeliskHome: env.BAZELISK_HOME } : {}),
  };
  if (parsed.dryRun) {
    // AC2: --dry-run prints the exact sandbox argv, spawns nothing.
    const first = sources[0];
    const crateName = sanitizedCrateName(first?.path ?? "main.rt", new Set());
    const target = `//tests/skott_e02s07/${crateName}:${crateName}`;
    const argv = buildCheckSandboxArgv({ ...checkCompilerOpts, actor: parsed.actor }, target);
    (seams.writeOut ?? console.log)(JSON.stringify(argv));
    return 0;
  }
  try {
    const result = await coreCheck({
      actor: parsed.actor,
      sources,
      compiler: {
        ...checkCompilerOpts,
        ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
        ...(parsed.remote !== null ? { remote: true } : {}),
      },
      seams: gate,
    });
    for (const row of result.rows) {
      const col = (ok: boolean | null) => (ok === null ? "not-run" : ok ? "ok" : "fail");
      (seams.writeOut ?? console.log)(
        `${row.source}: unproved=${col(row.unproved?.ok ?? null)} proved=${col(row.proved?.ok ?? null)} verdict=${row.verdict}`,
      );
      for (const d of [...(row.unproved?.diagnostics ?? []), ...(row.proved?.diagnostics ?? [])]) {
        writeErr(`${d.file}:${d.span.startLine}:${d.span.startCol} ${d.code} ${d.message}`);
      }
    }
    return result.accepted ? 0 : 1;
  } catch (error) {
    if (error instanceof SandboxRefusal) {
      writeErr(error.message);
      return error.exitCode;
    }
    console.error("[cli.check] adapter check failed", error);
    writeErr("compiler check failed unexpectedly; see stderr log");
    return 3;
  }
}

async function runSetup(parsed: ParsedArgs, seams: MainSeams): Promise<number> {
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const writeOut = seams.writeOut ?? ((t: string) => console.log(t));
  const root = seams.cwd ?? process.cwd();
  const env = seams.env ?? process.env;
  const gate = seams.gate ?? defaultGateSeams();
  // Every setup refusal below is audited (AC5d) with its AC5 exit code
  // before anything runs: unsafe flag -> 4, no --yes / no TTY -> 3,
  // typed decline -> 4.
  const setupSpec = {
    command: "setup",
    argv: ["skott", "setup"],
    projectRoot: root,
    actor: parsed.actor,
    ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
  };
  if (parsed.unsafeNoSandbox) {
    auditRefusalRecord(setupSpec, gate);
    writeErr("--unsafe-no-sandbox never covers compiler setup; setup is a separate ask-first action");
    return 4;
  }
  if (parsed.dryRun) {
    // AC1/AC2: --dry-run prints the setup-phase sandbox argv (network on,
    // $HOME hidden, writes only to the cache dir), spawns nothing.
    let dryPin;
    try {
      dryPin = readCompilerPin(root);
    } catch (error) {
      console.error("[cli.setup] pin read failed (dry-run)", error);
      writeErr(error instanceof Error ? error.message : "invalid compiler pin");
      return 2;
    }
    const cacheDir = compilerCacheDir(dryPin.sha256, env.HOME ?? undefined);
    const seedSource =
      env.SKOTT_SEED_BINARY ??
      (env.SKOTT_COMPILER_TREE !== undefined ? join(env.SKOTT_COMPILER_TREE, "rattle", "build", "rattle") : undefined);
    const argv = buildSandboxArgv({
      command: "setup",
      argv: seedSource !== undefined ? ["/bin/cp", seedSource, join(cacheDir, "rattle")] : ["skott", "setup"],
      projectRoot: root,
      actor: parsed.actor,
      network: true,
      cacheDir,
      yes: true,
      ...(env.SKOTT_COMPILER_TREE !== undefined ? { readOnlyBinds: [env.SKOTT_COMPILER_TREE] } : {}),
    });
    writeOut(JSON.stringify(argv));
    return 0;
  }
  writeOut(FIRST_BUILD_MESSAGE);
  if (!parsed.yes) {
    auditRefusalRecord(setupSpec, gate);
    writeErr("compiler setup refused: pass --yes after reading the first-build cost (setup also needs a TTY confirmation)");
    return 3;
  }
  const isTty = seams.stdinIsTTY ?? gate.stdinIsTTY;
  if (!isTty || !gate.stdoutIsTTY || !gate.openDevTty()) {
    auditRefusalRecord(setupSpec, gate);
    writeErr("compiler setup refused: no TTY confirmation available (fail closed)");
    return 3;
  }
  gate.writeStderr("compiler setup (network on, fetch/verify/build) — type \"yes\" to continue: ");
  if (gate.promptYes().trim() !== "yes") {
    auditRefusalRecord(setupSpec, gate);
    writeErr("compiler setup declined");
    return 4;
  }
  let pin;
  try {
    pin = readCompilerPin(root);
  } catch (error) {
    console.error("[cli.setup] pin read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid compiler pin");
    return 2;
  }
  try {
    const result = await coreSetup({
      pin,
      opts: {
        yes: true,
        log: writeOut,
        ...(env.SKOTT_COMPILER_TREE !== undefined ? { treeDir: env.SKOTT_COMPILER_TREE } : {}),
        ...(env.SKOTT_SEED_BINARY !== undefined ? { seedBinaryFrom: env.SKOTT_SEED_BINARY } : {}),
      },
      actor: parsed.actor,
      projectRoot: root,
      seams: gate,
    });
    writeOut(result.cacheHit ? `cache hit: ${result.cacheDir}` : `compiler ready: ${result.cacheDir}`);
    return 0;
  } catch (error) {
    if (error instanceof SandboxRefusal) {
      // coreSetup already audited this refusal before throwing.
      writeErr(error.message);
      return error.exitCode;
    }
    console.error("[cli.setup] ensureCompiler failed", error);
    writeErr(error instanceof Error ? error.message : "compiler setup failed");
    return 3;
  }
}

export async function main(argv: readonly string[] = process.argv.slice(2), seams: MainSeams = {}): Promise<number> {
  const writeOut = seams.writeOut ?? ((t: string) => console.log(t));
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  let parsed: ParsedArgs;
  try {
    parsed = parseArgv(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      writeErr(error.message);
      writeErr(USAGE);
      return 2;
    }
    throw error;
  }
  switch (parsed.command) {
    case "help":
      writeOut(USAGE);
      return parsed.help || argv.length === 0 ? 0 : 0;
    case "version":
      writeOut(`skott ${SKOTT_VERSION}`);
      return 0;
    case "doctor":
      return runDoctorCommand(undefined, writeOut);
    case "check":
    case "build":
      return runCheckOrBuild(parsed, seams);
    case "setup":
      return runSetup(parsed, seams);
    default: {
      // Audited refusal at dispatch (AC5d): with the unsafe flag this
      // is an out-of-scope command -> exit 4; without it the command
      // simply does not exist at M1 -> exit 3. Either way audited,
      // never a silent unaudited refusal.
      const gate = seams.gate ?? defaultGateSeams();
      auditRefusalRecord(
        {
          command: parsed.command,
          argv: ["skott", parsed.command],
          projectRoot: seams.cwd ?? process.cwd(),
          actor: parsed.actor,
          ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
          ...(parsed.remote !== null ? { remote: true } : {}),
        },
        gate,
      );
      if (parsed.unsafeNoSandbox) {
        writeErr(`--unsafe-no-sandbox covers only check and build, never ${parsed.command} (INTERIM-UNSAFE scope)`);
        return 4;
      }
      writeErr(`skott ${parsed.command} lands in a later epic; see USAGE`);
      return 3;
    }
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error("[cli.main]", error);
      process.exitCode = 3;
    },
  );
}
