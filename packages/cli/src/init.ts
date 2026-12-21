import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIRST_BUILD_MESSAGE, type DoctorSeams } from "@skott-lang/compiler-adapter";
import type { CompilerPin } from "@skott-lang/protocol";
import { runDoctorCommand } from "./doctor.ts";
import { EXIT_CODES } from "./exit-codes.ts";
import { SUPPORTED_EDITION } from "./pin.ts";

/**
 * `skott init` (E02-S08 AC1): in an empty directory, write
 * `skott.toml` (the one compiler pin + grammar edition), a sample
 * `.skott` program carrying one contract, and a `.gitignore` for the
 * generated `.skott/` tree; print the first-build cost BEFORE
 * anything could download (init itself downloads nothing), then run
 * the `doctor` preflight. Existing project files are never
 * overwritten (exit 2 naming the file). A doctor failure exits 3 —
 * the written files stay so the user can fix the environment and
 * re-run `skott doctor`/`setup` without re-init.
 */
export const DEFAULT_COMPILER_PIN: CompilerPin = {
  repo: "https://github.com/anthropics/rattle",
  rev: "3237c1496bb7566637d2bacf51c67d8c984d4e56",
  sha256: "1fb28353a08fe399666b416240cea931f5c5ded699238903ab9fae31c066abea",
};

export const INIT_TOML = `# Skott project config — the one compiler pin (no compiler.lock).
[language]
edition = "${SUPPORTED_EDITION}"

[compiler]
repo = "${DEFAULT_COMPILER_PIN.repo}"
rev = "${DEFAULT_COMPILER_PIN.rev}"
sha256 = "${DEFAULT_COMPILER_PIN.sha256}"
`;

// Aux-free on purpose: the sample must `check --mode proved` green
// straight after init, with no proofs/ lemma files to ship (live-
// proven on r38, docs/gates/E02-S08-cli.md). The corpus contract
// programs all carry a proofs/Lib.antt auto-tactic lemma because
// view/overflow goals are not discharged unaided; the identity
// contract below is definitional and proves with neither.
export const INIT_MAIN_SKOTT = `pub total fn Id(x: u32): u32
  ensures result == x;
{
    x
}

total fn main(): u8
  ensures result == 3;
{
    Id(3) as u8
}
`;

export const INIT_GITIGNORE = `.skott/
`;

export const INIT_FILES: readonly { name: string; content: string }[] = [
  { name: "skott.toml", content: INIT_TOML },
  { name: "main.skott", content: INIT_MAIN_SKOTT },
  { name: ".gitignore", content: INIT_GITIGNORE },
];

export async function runInitCommand(args: {
  root: string;
  json: boolean;
  writeOut: (text: string) => void;
  writeErr: (text: string) => void;
  doctorSeams?: DoctorSeams;
}): Promise<number> {
  const { root, writeOut, writeErr } = args;
  // First-build cost first, before any file that could trigger a
  // download or a build (AC1 ordering).
  if (args.json) writeErr(FIRST_BUILD_MESSAGE);
  else writeOut(FIRST_BUILD_MESSAGE);
  for (const file of INIT_FILES) {
    if (existsSync(join(root, file.name))) {
      writeErr(
        `skott init: ${file.name} already exists — refusing to overwrite (run init in an empty directory)`,
      );
      return EXIT_CODES.usage;
    }
  }
  try {
    for (const file of INIT_FILES) writeFileSync(join(root, file.name), file.content, "utf8");
  } catch (error) {
    console.error("[cli.init] writing project files failed", error);
    writeErr("skott init: cannot write project files here; see stderr log");
    return EXIT_CODES.envMissing;
  }
  if (args.json) {
    writeOut(
      JSON.stringify({
        event: "init",
        command: "init",
        files: INIT_FILES.map((f) => f.name),
      }),
    );
  }
  // Doctor preflight (AC1): the same seams/shape as `skott doctor`.
  const doctorCode = await runDoctorCommand(args.doctorSeams, writeOut, {
    json: args.json,
    writeErr,
  });
  if (doctorCode !== EXIT_CODES.ok) {
    writeErr(
      "skott init: project files written, but the doctor preflight failed (exit 3) — fix the hints above, then run `skott doctor` again",
    );
    return doctorCode;
  }
  const hint =
    "skott init: next steps: `skott setup --yes` (first compiler build), then `skott check --mode proved main.skott`";
  if (args.json) writeErr(hint);
  else writeOut(hint);
  return EXIT_CODES.ok;
}
