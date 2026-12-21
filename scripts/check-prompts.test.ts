// Tests for scripts/check-prompts.ts (E05-S02 AC2): built prompts
// pass; a seeded difference in the TASK text fails (exit 1 via the
// pure checker); a wrong GUIDE section fails; CLI --write then
// verify exits 0.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ARMS, buildPrompt, checkPromptSet, type Arm } from "./check-prompts.ts";

const TASK = "Write the program described here.";
const GUIDES = { skott: "SKOTT GUIDE", rt: "RT GUIDE", verus: "VERUS GUIDE" };
const CONTRACTS = {
  "skott.skott": "SKOTT CONTRACT",
  "rt.rt": "RT CONTRACT",
  "verus.rs": "V CONTRACT",
};
const GUIDE_FOR: Record<Arm, string> = {
  skott: "skott",
  rt: "rt",
  "rattle-nomcp": "rt",
  verus: "verus",
};
const CONTRACT_FOR: Record<Arm, string> = {
  skott: "skott.skott",
  rt: "rt.rt",
  "rattle-nomcp": "rt.rt",
  verus: "verus.rs",
};

function goodPrompts(): Partial<Record<Arm, string>> {
  const out: Partial<Record<Arm, string>> = {};
  for (const arm of ARMS) {
    out[arm] = buildPrompt(
      TASK,
      GUIDES[GUIDE_FOR[arm] as keyof typeof GUIDES],
      CONTRACTS[CONTRACT_FOR[arm] as keyof typeof CONTRACTS],
    );
  }
  return out;
}

test("built prompts pass the layout check", () => {
  assert.deepEqual(checkPromptSet(TASK, GUIDES, CONTRACTS, goodPrompts()), []);
});

test("seeded TASK difference across arms fails", () => {
  const prompts = goodPrompts();
  prompts.verus = buildPrompt("Write a DIFFERENT program.", GUIDES.verus, CONTRACTS["verus.rs"]);
  const problems = checkPromptSet(TASK, GUIDES, CONTRACTS, prompts);
  assert.ok(problems.some((p) => p.detail.includes("byte-identical")));
});

test("wrong GUIDE section and missing prompt fail", () => {
  const prompts = goodPrompts();
  prompts.rt = buildPrompt(TASK, "SKOTT GUIDE", CONTRACTS["rt.rt"]);
  delete prompts.skott;
  const problems = checkPromptSet(TASK, GUIDES, CONTRACTS, prompts);
  assert.ok(problems.some((p) => p.arm === "rt" && p.detail.includes("GUIDE")));
  assert.ok(problems.some((p) => p.arm === "skott" && p.detail.includes("missing")));
});

test("CLI --write regenerates prompts that then verify exit 0", () => {
  const root = mkdtempSync(join(tmpdir(), "check-prompts-"));
  const guides = join(root, "guides");
  mkdirSync(guides, { recursive: true });
  for (const [stem, text] of Object.entries(GUIDES)) {
    writeFileSync(join(guides, `${stem}.md`), `${text}\n`);
  }
  const task = join(root, "t1");
  mkdirSync(join(task, "contracts"), { recursive: true });
  mkdirSync(join(task, "prompts"), { recursive: true });
  writeFileSync(join(task, "spec.md"), `# t1\n\n<!-- BEGIN TASK -->\n${TASK}\n<!-- END TASK -->\n`);
  for (const [name, text] of Object.entries(CONTRACTS)) {
    writeFileSync(join(task, "contracts", name), `${text}\n`);
  }
  const script = join(process.cwd(), "scripts", "check-prompts.ts");
  const gen = spawnSync(process.execPath, [script, "--write", root], { encoding: "utf8" });
  assert.equal(gen.status, 0, gen.stdout + gen.stderr);
  assert.match(readFileSync(join(task, "prompts", "verus.md"), "utf8"), /VERUS GUIDE/);
  const verify = spawnSync(process.execPath, [script, root], { encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stdout + verify.stderr);
  // Seeded difference in one arm's TASK text exits 1 (AC2 verify).
  const verusPrompt = join(task, "prompts", "verus.md");
  writeFileSync(
    verusPrompt,
    readFileSync(verusPrompt, "utf8").replace(TASK, "Write a DIFFERENT program."),
  );
  const seeded = spawnSync(process.execPath, [script, root], { encoding: "utf8" });
  assert.equal(seeded.status, 1, seeded.stdout + seeded.stderr);
  assert.match(seeded.stdout, /byte-identical/);
});
