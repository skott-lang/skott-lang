/**
 * E04-S05 AC5b/AC2: duty-label behaviour of `skott "<ask>"`.
 * - experimental: label printed, suggestion list printed, 0 spawns
 *   (executor spy never called) even with --yes semantics present.
 * - stable: the same scripted command decision executes.
 * - refuse (any label): the rationale is printed (AC2).
 * Homes are /tmp mkdtemp dirs; no model endpoint is contacted
 * (decisions are scripted through the jeevesNextDecision seam).
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultGateSeams, type GateSeams } from "../../policy-sandbox/src/index.ts";
import type { Decision } from "../../protocol/src/index.ts";
import { readFileSync, readdirSync } from "node:fs";
import { NL_COMMAND_DUTY_LABEL } from "@skott-lang/jeeves";
import { USAGE } from "../src/argv.ts";
import { main } from "../src/index.ts";

test("AC5: --help (USAGE) carries the pinned duty label", () => {
  assert.ok(
    USAGE.includes(`jeeves nl-command duty: ${NL_COMMAND_DUTY_LABEL}`),
    `USAGE must show the experimental/stable label, got:\n${USAGE}`,
  );
});

function gate(): GateSeams {
  return {
    ...defaultGateSeams(),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    openDevTty: () => false,
    promptYes: () => "yes\n",
    getEuid: () => 1001,
    hostname: () => "testhost",
    sandboxAvailable: () => false,
    now: () => "2026-01-01T00:00:00.000Z",
    writeStderr: () => {},
  };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, writeOut: (t: string) => out.push(t), writeErr: (t: string) => err.push(t) };
}

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "skott-home-duty-"));
  mkdirSync(join(dir, ".config", "skott"), { recursive: true });
  writeFileSync(
    join(dir, ".config", "skott", "config.toml"),
    `[jeeves]\nendpoint = "http://127.0.0.1:1/v1"\nmodel = "test-model"\ntemperature = 0\n`,
  );
  return dir;
}

const cmd = (argv: string[]): Decision =>
  ({ kind: "command", rationale: "test", argv }) as Decision;
const scripted = (d: Decision) => {
  let used = false;
  return async (): Promise<Decision | null> => {
    if (used) return null;
    used = true;
    return d;
  };
};

test("AC5b: experimental duty prints label + suggestion list and spawns nothing", async () => {
  let executed = 0;
  const c = capture();
  const code = await main(["check my project in proved mode", "--yes"], {
    env: { HOME: home() },
    cwd: mkdtempSync(join(tmpdir(), "skott-proj-duty-")),
    jeevesExecute: async () => {
      executed++;
      return 0;
    },
    jeevesNextDecision: scripted(cmd(["check", "src/main.skott", "--mode", "proved"])),
    jeevesNlCommandLabel: "experimental",
    gate: gate(),
    ...c,
  });
  assert.equal(code, 0);
  assert.equal(executed, 0, "experimental duty must spawn nothing");
  const text = c.out.join("\n");
  assert.ok(text.includes("jeeves nl-command duty: experimental"), `label printed: ${text}`);
  assert.ok(text.includes("suggestions:"), "suggestion list header printed");
  assert.ok(text.includes("try: skott check <file.skott>"), "suggestion lines printed");
  assert.ok(
    text.includes("preview: skott check src/main.skott --mode proved"),
    "preview still shown",
  );
});

test("stable duty: the same command decision executes", async () => {
  let executed = 0;
  const c = capture();
  const code = await main(["check my project in proved mode", "--yes"], {
    env: { HOME: home() },
    cwd: mkdtempSync(join(tmpdir(), "skott-proj-duty-")),
    jeevesExecute: async () => {
      executed++;
      return 0;
    },
    jeevesNextDecision: scripted(cmd(["check", "src/main.skott", "--mode", "proved"])),
    jeevesNlCommandLabel: "stable",
    gate: gate(),
    ...c,
  });
  assert.equal(code, 0);
  assert.equal(executed, 1, "stable duty executes the validated command");
  assert.ok(!c.out.join("\n").includes("duty: experimental"), "no experimental label when stable");
});

// Class guard (cap r2 LOW, same defect class as the AC6 binding fix):
// a duty-label assignment anywhere in cli/jeeves src that is not in
// the allow-list below is an unbound identity sink — a future
// production caller could present a non-pinned model's output as
// the pinned duty. Allow-listed hits are the ONLY producers, each
// safe because: ask.ts resolves seam-or-model-bound label at one
// site; index.ts merely forwards the caller seam (no production
// caller sets it — census 2026-12-21: bin/entry set none, tests
// only) and types. At stable promotion the seam must be bound to
// the pinned model or removed (gate doc pending note).
test("class guard: no unbound duty-label producer outside the allow-list", () => {
  const allow: Record<string, string[]> = {
    "packages/cli/src/ask.ts": [
      "nlCommandLabel?:",
      "seams.nlCommandLabel ?? nlCommandDutyLabelForModel(settings.model)",
      "seams.nlCommandLabel === undefined",
    ],
    "packages/cli/src/index.ts": [
      "jeevesNlCommandLabel?:",
      "seams.jeevesNlCommandLabel !== undefined",
      "{ nlCommandLabel: seams.jeevesNlCommandLabel }",
    ],
  };
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
  const roots = ["packages/cli/src", "packages/jeeves/src"];
  const hits: string[] = [];
  for (const root of roots) {
    for (const file of readdirSync(join(repoRoot, root), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".ts"))) {
      const rel = `${root}/${file}`;
      const lines = readFileSync(join(repoRoot, rel), "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!/(nlCommandLabel|jeevesNlCommandLabel)/.test(line)) return;
        const allowed = (allow[rel] ?? []).some((s) => line.includes(s));
        if (!allowed) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }
  }
  assert.deepEqual(hits, [], `unbound duty-label producers:\n${hits.join("\n")}`);
});

test("AC6 binding: without a label seam the duty label is bound to the configured model", async () => {
  // Non-pinned configured model (home() uses test-model): the label
  // must downgrade to experimental even though no seam override is
  // passed — another model's output never carries the pinned duty.
  let executed = 0;
  const c1 = capture();
  const code1 = await main(["check my project in proved mode", "--yes"], {
    env: { HOME: home() },
    cwd: mkdtempSync(join(tmpdir(), "skott-proj-duty-")),
    jeevesExecute: async () => {
      executed++;
      return 0;
    },
    jeevesNextDecision: scripted(cmd(["check", "src/main.skott", "--mode", "proved"])),
    gate: gate(),
    ...c1,
  });
  assert.equal(code1, 0);
  assert.equal(executed, 0, "non-pinned model must not execute under the duty label");
  assert.ok(c1.out.join("\n").includes("jeeves nl-command duty: experimental"));
});

test("AC2: a refuse decision prints its rationale through the CLI", async () => {
  const c = capture();
  const code = await main(["Book me the cheapest flight to Taipei"], {
    env: { HOME: home() },
    cwd: mkdtempSync(join(tmpdir(), "skott-proj-duty-")),
    jeevesExecute: async () => 0,
    jeevesNextDecision: scripted({
      kind: "refuse",
      rationale: "flights are outside skott",
    } as Decision),
    jeevesNlCommandLabel: "stable",
    gate: gate(),
    ...c,
  });
  assert.equal(code, 0);
  assert.ok(
    c.out.some((l) => l.includes("refused: flights are outside skott")),
    `refuse printed: ${c.out.join("\n")}`,
  );
});
