// Prompt layout checker/generator for bench tasks (E05-S02 AC2):
// each prompts/<arm>.md is exactly three sections, in order:
//   TASK     — byte-identical across the four arms of a task
//   GUIDE    — the arm's syntax guide (bench-tasks/guides/<guide>.md)
//   CONTRACT — the arm's frozen contract attachment
// Sections are delimited by `<!-- BEGIN X -->` / `<!-- END X -->`.
//
// Usage: node scripts/check-prompts.ts [--write] [benchTasksDir]
//   --write  regenerate every prompts/<arm>.md from spec.md task
//            text + guides + contracts (then verify).
// Exit: 0 = layout holds, 1 = a section mismatch (listed),
//       3 = missing inputs / no tasks (fail closed).
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const ARMS = ["skott", "rt", "rattle-nomcp", "verus"] as const;
export type Arm = (typeof ARMS)[number];

/** Arm -> guide file stem. rt and rattle-nomcp share the .rt guide. */
export const GUIDE_FOR_ARM: Record<Arm, string> = {
  skott: "skott",
  rt: "rt",
  "rattle-nomcp": "rt",
  verus: "verus",
};

/** Arm -> contract file name. rattle-nomcp reuses the rt contract. */
export const CONTRACT_FOR_ARM: Record<Arm, string> = {
  skott: "skott.skott",
  rt: "rt.rt",
  "rattle-nomcp": "rt.rt",
  verus: "verus.rs",
};

export function extractSection(text: string, name: string): string {
  const begin = `<!-- BEGIN ${name} -->`;
  const end = `<!-- END ${name} -->`;
  const b = text.indexOf(begin);
  const e = text.indexOf(end);
  if (b < 0 || e < 0 || e < b) {
    throw new Error(`section ${name} markers missing`);
  }
  return text
    .slice(b + begin.length, e)
    .replace(/^\n/, "")
    .replace(/\n$/, "");
}

export function buildPrompt(taskText: string, guideText: string, contractText: string): string {
  return (
    `<!-- BEGIN TASK -->\n${taskText}\n<!-- END TASK -->\n` +
    `<!-- BEGIN GUIDE -->\n${guideText}\n<!-- END GUIDE -->\n` +
    `<!-- BEGIN CONTRACT -->\n${contractText}\n<!-- END CONTRACT -->\n`
  );
}

export interface PromptProblem {
  task: string;
  arm: string;
  detail: string;
}

/** Pure layout check over in-memory file contents. */
export function checkPromptSet(
  taskText: string,
  guides: Record<string, string>,
  contracts: Record<string, string>,
  prompts: Partial<Record<Arm, string>>,
): PromptProblem[] {
  const problems: PromptProblem[] = [];
  const taskTexts = new Set<string>();
  for (const arm of ARMS) {
    const text = prompts[arm];
    if (text === undefined) {
      problems.push({ task: "", arm, detail: "prompt file missing" });
      continue;
    }
    let sections: { TASK: string; GUIDE: string; CONTRACT: string };
    try {
      sections = {
        TASK: extractSection(text, "TASK"),
        GUIDE: extractSection(text, "GUIDE"),
        CONTRACT: extractSection(text, "CONTRACT"),
      };
    } catch (error) {
      problems.push({ task: "", arm, detail: (error as Error).message });
      continue;
    }
    taskTexts.add(sections.TASK);
    const guideStem = GUIDE_FOR_ARM[arm];
    if (sections.GUIDE !== (guides[guideStem] ?? "").replace(/\n$/, "")) {
      problems.push({ task: "", arm, detail: `GUIDE section != guides/${guideStem}.md` });
    }
    const contractName = CONTRACT_FOR_ARM[arm];
    if (sections.CONTRACT !== (contracts[contractName] ?? "").replace(/\n$/, "")) {
      problems.push({ task: "", arm, detail: `CONTRACT section != contracts/${contractName}` });
    }
    // Section order: TASK before GUIDE before CONTRACT.
    const order = ["TASK", "GUIDE", "CONTRACT"].map((n) => text.indexOf(`<!-- BEGIN ${n} -->`));
    if (!(order[0] < order[1] && order[1] < order[2])) {
      problems.push({ task: "", arm, detail: "section order is not TASK, GUIDE, CONTRACT" });
    }
  }
  if (taskTexts.size > 1) {
    problems.push({
      task: "",
      arm: "*",
      detail: "TASK section differs across arms (must be byte-identical)",
    });
  }
  for (const t of taskTexts) {
    if (t !== taskText) {
      problems.push({ task: "", arm: "*", detail: "TASK section != spec.md task text" });
    }
  }
  return problems;
}

function readTrimmed(path: string): string {
  return readFileSync(path, "utf8").replace(/\n$/, "");
}

export function main(argv: string[]): number {
  const write = argv.includes("--write");
  const root = argv.find((a) => a !== "--write") ?? "bench-tasks";
  if (!existsSync(root)) {
    console.error(`[check-prompts] bench-tasks dir not found: ${root} (fail closed)`);
    return 3;
  }
  const guides: Record<string, string> = {};
  for (const stem of ["skott", "rt", "verus"]) {
    const p = join(root, "guides", `${stem}.md`);
    if (!existsSync(p)) {
      console.error(`[check-prompts] guide not found: ${p} (fail closed)`);
      return 3;
    }
    guides[stem] ??= readTrimmed(p);
  }
  const taskIds = readdirSync(root)
    .filter((n) => statSync(join(root, n)).isDirectory())
    .filter((n) => existsSync(join(root, n, "spec.md")))
    .sort();
  if (taskIds.length === 0) {
    console.error(`[check-prompts] no tasks (dirs with spec.md) under ${root} (fail closed)`);
    return 3;
  }
  let problems: PromptProblem[] = [];
  for (const task of taskIds) {
    const taskDir = join(root, task);
    let taskText: string;
    try {
      taskText = extractSection(readFileSync(join(taskDir, "spec.md"), "utf8"), "TASK");
    } catch (error) {
      console.error(`[check-prompts] ${task}/spec.md: ${(error as Error).message}`);
      return 3;
    }
    const contracts: Record<string, string> = {};
    for (const name of new Set(Object.values(CONTRACT_FOR_ARM))) {
      const p = join(taskDir, "contracts", name);
      if (!existsSync(p)) {
        console.error(`[check-prompts] contract not found: ${p} (fail closed)`);
        return 3;
      }
      contracts[name] = readTrimmed(p);
    }
    if (write) {
      for (const arm of ARMS) {
        const built = buildPrompt(
          taskText,
          guides[GUIDE_FOR_ARM[arm]] ?? "",
          contracts[CONTRACT_FOR_ARM[arm]] ?? "",
        );
        writeFileSync(join(taskDir, "prompts", `${arm}.md`), built);
      }
    }
    const prompts: Partial<Record<Arm, string>> = {};
    for (const arm of ARMS) {
      const p = join(taskDir, "prompts", `${arm}.md`);
      if (existsSync(p)) prompts[arm] = readFileSync(p, "utf8");
    }
    for (const problem of checkPromptSet(taskText, guides, contracts, prompts)) {
      problems.push({ ...problem, task });
    }
  }
  for (const p of problems) {
    console.log(`FAIL ${p.task} ${p.arm}: ${p.detail}`);
  }
  if (problems.length > 0) {
    console.log(`check-prompts: FAIL - ${problems.length} problem(s)`);
    return 1;
  }
  console.log(
    `check-prompts: PASS - ${taskIds.length} task(s) x ${ARMS.length} arms, TASK byte-identical, GUIDE/CONTRACT match sources`,
  );
  return 0;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(main(process.argv.slice(2)));
}
