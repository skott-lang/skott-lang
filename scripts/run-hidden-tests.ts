// Hidden-test runner for bench tasks (E05-S02 AC1/AC4): executes a
// built CLI by stdin and args against bench-tasks/<id>/hidden-tests/
// cases.json and compares stdout and exit code exactly.
//
// Usage: node scripts/run-hidden-tests.ts <binary> <taskDir>
// Exit: 0 = every case passes, 1 = a case failed (listed),
//       3 = usage/input error (fail closed: no binary, no cases,
//           malformed case file, timeouts are failures not passes).
// Case stdin is a UTF-8 string, or `stdin_b64` (base64 bytes) for
// binary input. stderr is not compared (usage lines go there).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface HiddenCase {
  name: string;
  category: string;
  stdin?: string;
  stdin_b64?: string;
  args: string[];
  stdout: string;
  exit: number;
}

export interface HiddenCaseFile {
  task: string;
  shape: string;
  cases: HiddenCase[];
}

export function parseCases(text: string): HiddenCaseFile {
  const data: unknown = JSON.parse(text);
  if (typeof data !== "object" || data === null) {
    throw new Error("cases.json is not an object");
  }
  const file = data as HiddenCaseFile;
  if (typeof file.task !== "string" || typeof file.shape !== "string") {
    throw new Error("cases.json task/shape must be strings");
  }
  if (!Array.isArray(file.cases) || file.cases.length === 0) {
    throw new Error("cases.json has no cases");
  }
  for (const c of file.cases) {
    if (
      typeof c.name !== "string" ||
      typeof c.category !== "string" ||
      !Array.isArray(c.args) ||
      typeof c.stdout !== "string" ||
      typeof c.exit !== "number"
    ) {
      throw new Error(`case ${JSON.stringify(c.name)} is malformed`);
    }
    if (c.stdin !== undefined && typeof c.stdin !== "string") {
      throw new Error(`case ${c.name}: stdin must be a string`);
    }
    if (c.stdin_b64 !== undefined && typeof c.stdin_b64 !== "string") {
      throw new Error(`case ${c.name}: stdin_b64 must be a string`);
    }
    if (c.stdin !== undefined && c.stdin_b64 !== undefined) {
      throw new Error(`case ${c.name}: stdin and stdin_b64 are mutually exclusive`);
    }
  }
  return file;
}

export function caseStdin(c: HiddenCase): Buffer {
  if (c.stdin_b64 !== undefined) return Buffer.from(c.stdin_b64, "base64");
  return Buffer.from(c.stdin ?? "", "utf8");
}

export interface CaseResult {
  name: string;
  category: string;
  ok: boolean;
  detail: string;
}

/** Pure comparison of one observed run against a case. */
export function checkCase(
  c: HiddenCase,
  observed: { stdout: string; exit: number | null; error?: string },
): CaseResult {
  if (observed.error !== undefined) {
    return { name: c.name, category: c.category, ok: false, detail: observed.error };
  }
  if (observed.exit === null) {
    return { name: c.name, category: c.category, ok: false, detail: "process killed (signal)" };
  }
  if (observed.exit !== c.exit) {
    return {
      name: c.name,
      category: c.category,
      ok: false,
      detail: `exit ${observed.exit} != ${c.exit}`,
    };
  }
  if (observed.stdout !== c.stdout) {
    return {
      name: c.name,
      category: c.category,
      ok: false,
      detail: `stdout ${JSON.stringify(observed.stdout)} != ${JSON.stringify(c.stdout)}`,
    };
  }
  return { name: c.name, category: c.category, ok: true, detail: "pass" };
}

export function runCases(binary: string, file: HiddenCaseFile): CaseResult[] {
  const results: CaseResult[] = [];
  for (const c of file.cases) {
    const r = spawnSync(binary, c.args, {
      input: caseStdin(c),
      timeout: 10000,
      maxBuffer: 10 * 1024 * 1024,
    });
    if (r.error !== undefined) {
      results.push(
        checkCase(c, {
          stdout: "",
          exit: null,
          error: `${c.name}: spawn failed: ${r.error.message}`,
        }),
      );
      continue;
    }
    results.push(
      checkCase(c, {
        stdout: (r.stdout ?? Buffer.alloc(0)).toString("utf8"),
        exit: r.status,
      }),
    );
  }
  return results;
}

export function main(argv: string[]): number {
  const binary = argv[0];
  const taskDir = argv[1];
  if (binary === undefined || taskDir === undefined) {
    console.error("[run-hidden-tests] usage: run-hidden-tests.ts <binary> <taskDir>");
    return 3;
  }
  if (!existsSync(binary)) {
    console.error(`[run-hidden-tests] binary not found: ${binary} (fail closed)`);
    return 3;
  }
  const casesPath = join(taskDir, "hidden-tests", "cases.json");
  if (!existsSync(casesPath)) {
    console.error(`[run-hidden-tests] cases not found: ${casesPath} (fail closed)`);
    return 3;
  }
  let file: HiddenCaseFile;
  try {
    file = parseCases(readFileSync(casesPath, "utf8"));
  } catch (error) {
    console.error(`[run-hidden-tests] cannot parse ${casesPath}: ${(error as Error).message}`);
    return 3;
  }
  const results = runCases(binary, file);
  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed++;
    console.log(`${r.ok ? "PASS" : "FAIL"} ${file.task}/${r.name} [${r.category}] ${r.detail}`);
  }
  console.log(
    `run-hidden-tests: ${file.task} ${results.length - failed}/${results.length} case(s) pass`,
  );
  return failed === 0 ? 0 : 1;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(main(process.argv.slice(2)));
}
