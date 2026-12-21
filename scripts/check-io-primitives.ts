// E05-S10 AC2: reject benchmark tasks that use an I/O primitive the
// E05-S10 probe recorded as FAIL in docs/gates/M4-io-probe.md.
// E05-S02's task-check calls this script before a task is accepted.
//
// Usage: node scripts/check-io-primitives.ts [gateFile] [taskDir]
//   gateFile  default docs/gates/M4-io-probe.md
//   taskDir   default bench-tasks/
// Exit: 0 = every FAILed primitive is unused by the tasks (or there
//       are no tasks), 1 = a FAILed primitive is used (listed),
//       3 = gate file missing/unparseable (fail closed).
// Primitive markers are documented regexes over task text; they
// cover the Rattle std surface found in the pinned tree, plus the
// plausible alternate spellings of the same surface (round-2
// TC#BE-FAILPATH-SWEEP): bare `args()` after a `use`, `Args::`,
// `std::io::stdin`/`stdin.lock`, `StdinLock`, `BufReader::new`
// (wraps stdin or a file — flagged for both), `read_to_end`,
// `std::fs::File`, `File::open|create`, `fs::read|write`,
// `BufWriter::new`, `OpenOptions`. The accepted surface is also
// pinned in docs/gates/M4-io-probe.md (AC2 section). A task that
// hides a primitive behind a renamed alias can still evade these
// text markers; that limit is stated in the gate file.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

export type Primitive = "args" | "stdin" | "file";

export const PRIMITIVE_MARKERS: Record<Primitive, RegExp> = {
  args: /env::args|args_os|next_bytes\s*\(|\bArgs\s*::|\bargs\s*\(\s*\)/,
  stdin:
    /stdin|read_line|StdinSession|stdin_session|StdinLock|BufReader\s*::\s*new|read_to_end\s*\(/,
  file: /fs::(read|write|File)|read_to_string|File\s*::\s*(open|create)|OpenOptions|BufReader\s*::\s*new|BufWriter\s*::\s*new|read_to_end\s*\(/,
};

export interface IoProbeVerdicts {
  args: "PASS" | "FAIL";
  stdin: "PASS" | "FAIL";
  file: "PASS" | "FAIL";
}

/** Parse the 3-row verdict table in the gate file. Throws on absence. */
export function parseIoProbeGate(gateText: string): IoProbeVerdicts {
  const verdicts = {} as IoProbeVerdicts;
  for (const line of gateText.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    // Table rows look like: | args | PASS | ... |
    if (cells.length >= 3) {
      const name = cells[1] ?? "";
      const verdict = cells[2] ?? "";
      if (name === "args" || name === "stdin" || name === "file") {
        if (verdict === "PASS" || verdict === "FAIL") {
          verdicts[name] = verdict;
        }
      }
    }
  }
  if (verdicts.args === undefined || verdicts.stdin === undefined || verdicts.file === undefined) {
    throw new Error("gate file does not contain PASS/FAIL rows for args, stdin and file");
  }
  return verdicts;
}

export interface PrimitiveViolation {
  primitive: Primitive;
  file: string;
  line: number;
  text: string;
}

/** Find uses of the given primitives in one file's text. */
export function findPrimitiveUses(
  file: string,
  text: string,
  primitives: Primitive[],
): PrimitiveViolation[] {
  const violations: PrimitiveViolation[] = [];
  const lines = text.split("\n");
  for (const primitive of primitives) {
    const pattern = PRIMITIVE_MARKERS[primitive];
    for (let i = 0; i < lines.length; i++) {
      if (pattern.test(lines[i] ?? "")) {
        violations.push({ primitive, file, line: i + 1, text: (lines[i] ?? "").trim() });
      }
    }
  }
  return violations;
}

export interface TaskFile {
  path: string;
  text: string;
}

/** Pure core: violations of FAILed primitives across all task files. */
export function checkTasksAgainstGate(
  verdicts: IoProbeVerdicts,
  files: TaskFile[],
): PrimitiveViolation[] {
  const failed = (Object.keys(verdicts) as Primitive[]).filter((p) => verdicts[p] === "FAIL");
  if (failed.length === 0) return [];
  return files.flatMap((f) => findPrimitiveUses(f.path, f.text, failed));
}

function collectTaskFiles(dir: string): TaskFile[] {
  if (!existsSync(dir)) return [];
  const files: TaskFile[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (/\.(rt|skott|md|ts)$/.test(entry)) {
        files.push({ path: relative(dir, full), text: readFileSync(full, "utf8") });
      }
    }
  };
  walk(dir);
  return files;
}

export function main(argv: string[]): number {
  const gateFile = argv[0] ?? "docs/gates/M4-io-probe.md";
  const taskDir = argv[1] ?? "bench-tasks";
  if (!existsSync(gateFile)) {
    console.error(`check-io-primitives: gate file not found: ${gateFile} (fail closed)`);
    return 3;
  }
  let verdicts: IoProbeVerdicts;
  try {
    verdicts = parseIoProbeGate(readFileSync(gateFile, "utf8"));
  } catch (error) {
    console.error(`check-io-primitives: ${(error as Error).message} (fail closed)`);
    return 3;
  }
  const failed = (Object.keys(verdicts) as Primitive[]).filter((p) => verdicts[p] === "FAIL");
  for (const primitive of failed) {
    console.log(`FAILed primitive (task design restricted): ${primitive}`);
  }
  const files = collectTaskFiles(taskDir);
  if (files.length === 0) {
    console.log(
      `check-io-primitives: no task files under ${taskDir}; nothing uses a FAILed primitive`,
    );
    return 0;
  }
  const violations = checkTasksAgainstGate(verdicts, files);
  if (violations.length > 0) {
    for (const v of violations) {
      console.log(`VIOLATION ${v.file}:${v.line} uses FAILed primitive ${v.primitive}: ${v.text}`);
    }
    return 1;
  }
  console.log(`check-io-primitives: OK - ${files.length} task file(s) use no FAILed primitive`);
  return 0;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(main(process.argv.slice(2)));
}
