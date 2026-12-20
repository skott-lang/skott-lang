#!/usr/bin/env node
/** `skott` CLI entry point: argv -> core services (actor "cli" defaulted by the parser only). */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FIRST_BUILD_MESSAGE } from "@skott-lang/compiler-adapter";
import type { SourceInput } from "@skott-lang/compiler-adapter";
import {
  auditRefusalRecord,
  authorize,
  defaultGateSeams,
  SandboxRefusal,
  type GateSeams,
} from "@skott-lang/policy-sandbox";
import { USAGE, UsageError, parseArgv, unsafeScopeError, type ParsedArgs } from "./argv.ts";
import { coreCheck, coreSetup } from "./core.ts";
import { runDoctorCommand } from "./doctor.ts";
import { readCompilerPin } from "./pin.ts";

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
  const sources = readSources(parsed.paths, root);
  try {
    const result = await coreCheck({
      actor: parsed.actor,
      sources,
      compiler: {
        rev: pin.rev,
        compilerTree,
        bazelPath,
        outputUserRoot,
        projectRoot: root,
        ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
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
  if (parsed.unsafeNoSandbox) {
    writeErr("--unsafe-no-sandbox never covers compiler setup; setup is a separate ask-first action");
    return 4;
  }
  writeOut(FIRST_BUILD_MESSAGE);
  if (!parsed.yes) {
    writeErr("compiler setup refused: pass --yes after reading the first-build cost (setup also needs a TTY confirmation)");
    return 3;
  }
  const isTty = seams.stdinIsTTY ?? gate.stdinIsTTY;
  if (!isTty || !gate.openDevTty()) {
    writeErr("compiler setup refused: no TTY confirmation available (fail closed)");
    return 3;
  }
  gate.writeStderr("compiler setup (network on, fetch/verify/build) — type \"yes\" to continue: ");
  if (gate.promptYes().trim() !== "yes") {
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
      },
      ttyConfirmed: true,
    });
    writeOut(result.cacheHit ? `cache hit: ${result.cacheDir}` : `compiler ready: ${result.cacheDir}`);
    return 0;
  } catch (error) {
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
    default:
      writeErr(`skott ${parsed.command} lands in a later epic; see USAGE`);
      return 3;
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
