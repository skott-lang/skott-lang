#!/usr/bin/env node
/**
 * `skott` executable entry (E02-S10): the SAME module is the entry of
 * the tsc build (`dist/bin.js`), the esbuild ESM bundle
 * (`dist/skott.js`, the npm artefact) and the CJS bundle
 * (`dist/skott.cjs`, the Node SEA input).
 *
 * Cold start (AC3): this entry statically imports ONLY the light
 * argv parser, the exit-code table and the version constants. The
 * `version`/`help` fast paths and argv usage errors are answered
 * here without touching the transpiler, the zod schemas or any
 * workspace package; every other command lazy-imports `./index.ts`
 * (in the single-file bundles esbuild turns that dynamic import into
 * a lazily-initialised module, so heavy module init never runs for
 * `skott version`). No top-level await: the CJS bundle must stay
 * SEA-loadable.
 */
import { parseArgv, USAGE, UsageError } from "./argv.ts";
import { EXIT_CODES, EXIT_CODE_MEANINGS } from "./exit-codes.ts";
import { SCHEMA_VERSION, SKOTT_VERSION } from "./version.ts";

async function run(argv: readonly string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgv(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      console.error(USAGE);
      if (argv.includes("--json")) {
        console.log(
          JSON.stringify({
            schemaVersion: SCHEMA_VERSION,
            command: "unknown",
            exit: EXIT_CODES.usage,
            ok: false,
            meaning: EXIT_CODE_MEANINGS[EXIT_CODES.usage],
          }),
        );
      }
      return EXIT_CODES.usage;
    }
    throw error;
  }
  if (parsed.command === "version") {
    if (parsed.json) {
      console.log(JSON.stringify({ version: SKOTT_VERSION, schemaVersion: SCHEMA_VERSION }));
    } else {
      console.log(`skott ${SKOTT_VERSION}`);
    }
    return EXIT_CODES.ok;
  }
  if (parsed.command === "help") {
    if (parsed.json) {
      console.log(
        JSON.stringify({
          schemaVersion: SCHEMA_VERSION,
          command: "help",
          exit: EXIT_CODES.ok,
          ok: true,
          meaning: EXIT_CODE_MEANINGS[EXIT_CODES.ok],
          usage: USAGE,
        }),
      );
    } else {
      console.log(USAGE);
    }
    return EXIT_CODES.ok;
  }
  const { main } = await import("./index.ts");
  return main(argv);
}

run(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error("[cli.bin]", error);
    process.exitCode = 3;
  },
);
