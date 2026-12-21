import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  argvToPolicyRequest,
  defaultGateSeams,
  type GateSeams,
  type PolicyRequest,
} from "../../policy-sandbox/src/index.ts";
import type { Decision } from "../../protocol/src/index.ts";
import { runConfigCommand } from "../src/config.ts";
import { main } from "../src/index.ts";

function gate(over: Partial<GateSeams> = {}): GateSeams {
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
    ...over,
  };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, writeOut: (t: string) => out.push(t), writeErr: (t: string) => err.push(t) };
}

function home(extra = ""): string {
  const dir = mkdtempSync(join(tmpdir(), "skott-home-loop-"));
  mkdirSync(join(dir, ".config", "skott"), { recursive: true });
  writeFileSync(
    join(dir, ".config", "skott", "config.toml"),
    `[jeeves]\nendpoint = "http://127.0.0.1:1/v1"\nmodel = "test-model"\ntemperature = 0\n${extra}`,
  );
  return dir;
}

function root(): string {
  return mkdtempSync(join(tmpdir(), "skott-proj-loop-"));
}

const cmd = (argv: string[]): Decision =>
  ({ kind: "command", rationale: "test", argv }) as Decision;

function scripted(decisions: (Decision | null)[]) {
  let i = 0;
  return async (): Promise<Decision | null> => (i < decisions.length ? decisions[i++]! : null);
}

test("config: jeeves.maxSteps/tokenCeiling accept positive integers, refuse zero/negative/non-numeric (nothing written)", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-home-cfg-"));
  assert.equal(runConfigCommand({ paths: ["set", "jeeves.maxSteps", "3"], homeDir: dir }).exit, 0);
  assert.equal(
    runConfigCommand({ paths: ["set", "jeeves.tokenCeiling", "1000"], homeDir: dir }).exit,
    0,
  );
  for (const bad of [
    ["set", "jeeves.maxSteps", "0"],
    ["set", "jeeves.maxSteps", "-1"],
    ["set", "jeeves.tokenCeiling", "abc"],
    ["set", "jeeves.tokenCeiling", "1.5"],
  ]) {
    assert.equal(runConfigCommand({ paths: bad, homeDir: dir }).exit, 2, JSON.stringify(bad));
  }
  const got = runConfigCommand({ paths: ["get", "jeeves.maxSteps"], homeDir: dir });
  assert.deepEqual(
    got.lines,
    ["jeeves.maxSteps = 3"],
    "refused writes left the accepted value intact",
  );
});

test("AC3 via CLI: TTY yes executes, TTY no denies, no-TTY without --yes denies (3 runs)", async () => {
  const h = home();
  const r = root();
  let executed = 0;
  const exec = async (): Promise<number> => {
    executed++;
    return 0;
  };

  const c1 = capture();
  const code1 = await main(["check my project"], {
    env: { HOME: h },
    cwd: r,
    jeevesExecute: exec,
    jeevesNextDecision: scripted([cmd(["check", "src/main.skott"])]),
    jeevesNlCommandLabel: "stable", // E04-S05: loop-mechanics test, pin duty
    gate: gate({
      stdinIsTTY: true,
      stdoutIsTTY: true,
      openDevTty: () => true,
      promptYes: () => "yes\n",
    }),
    ...c1,
  });
  assert.equal(code1, 0);
  assert.equal(executed, 1, "TTY yes executed");
  assert.ok(
    c1.out.some((l) => l.startsWith("preview:")),
    "preview first",
  );

  executed = 0;
  const c2 = capture();
  const code2 = await main(["check my project"], {
    env: { HOME: h },
    cwd: r,
    jeevesExecute: exec,
    jeevesNextDecision: scripted([cmd(["check", "src/main.skott"])]),
    jeevesNlCommandLabel: "stable", // E04-S05: loop-mechanics test, pin duty
    gate: gate({
      stdinIsTTY: true,
      stdoutIsTTY: true,
      openDevTty: () => true,
      promptYes: () => "no\n",
    }),
    ...c2,
  });
  assert.equal(code2, 4);
  assert.equal(executed, 0, "TTY no executed nothing");

  executed = 0;
  const c3 = capture();
  const code3 = await main(["check my project"], {
    env: { HOME: h },
    cwd: r,
    jeevesExecute: exec,
    jeevesNextDecision: scripted([cmd(["check", "src/main.skott"])]),
    jeevesNlCommandLabel: "stable", // E04-S05: loop-mechanics test, pin duty
    gate: gate(),
    ...c3,
  });
  assert.equal(code3, 4, "no-TTY exit 4");
  assert.equal(executed, 0, "no-TTY executed nothing");
});

test("AC4 via CLI: maxSteps=2 config stops a 5-step plan naming maxSteps; tokenCeiling=1 names tokenCeiling", async () => {
  const r = root();
  let executed = 0;
  const exec = async (): Promise<number> => {
    executed++;
    return 0;
  };
  const five = Array.from({ length: 5 }, () => cmd(["doctor"]));

  const c1 = capture();
  const code1 = await main(["do five things"], {
    env: { HOME: home("maxSteps = 2\n") },
    cwd: r,
    jeevesExecute: exec,
    jeevesNextDecision: scripted(five),
    jeevesNlCommandLabel: "stable", // E04-S05: pin duty
    gate: gate(),
    ...c1,
  });
  assert.equal(code1, 0);
  assert.equal(executed, 2);
  assert.ok(
    c1.err.some((l) => l.includes("maxSteps ceiling hit")),
    JSON.stringify(c1.err),
  );

  executed = 0;
  const c2 = capture();
  const code2 = await main(["do five things"], {
    env: { HOME: home("tokenCeiling = 1\n") },
    cwd: r,
    jeevesExecute: exec,
    jeevesNextDecision: scripted(five),
    jeevesNlCommandLabel: "stable", // E04-S05: pin duty
    gate: gate(),
    ...c2,
  });
  assert.equal(code2, 0);
  assert.equal(executed, 0);
  assert.ok(
    c2.err.some((l) => l.includes("tokenCeiling ceiling hit")),
    JSON.stringify(c2.err),
  );
});

test("AC5 via CLI: thinking lines on stderr, 'nothing to do' for empty plan, 'refused by policy' exit 4 audited", async () => {
  const h = home();
  const r = root();
  let executed = 0;
  const exec = async (): Promise<number> => {
    executed++;
    return 0;
  };

  const c1 = capture();
  const code1 = await main(["anything"], {
    env: { HOME: h },
    cwd: r,
    jeevesExecute: exec,
    jeevesNextDecision: scripted([null]),
    gate: gate(),
    ...c1,
  });
  assert.equal(code1, 0);
  assert.ok(c1.out.includes("nothing to do"), `nothing to do: ${JSON.stringify(c1.out)}`);
  assert.ok(
    c1.err.some((l) => l.includes("thinking")),
    "thinking line on stderr",
  );

  const c2 = capture();
  const code2 = await main(["run rm please"], {
    env: { HOME: h },
    cwd: r,
    jeevesExecute: exec,
    jeevesNextDecision: scripted([cmd(["check", "src/main.skott;rm -rf /"])]),
    gate: gate(),
    ...c2,
  });
  assert.equal(code2, 4);
  assert.equal(executed, 0);
  assert.ok(
    c2.err.some((l) => l.includes("refused by policy")),
    JSON.stringify(c2.err),
  );
  const auditPath = join(r, ".skott", "audit.log");
  assert.ok(existsSync(auditPath), "refusal audited");
  assert.ok(readFileSync(auditPath, "utf8").includes('"decision":"refuse"'));
});

test("AC2a via CLI entry point: 10 fixtures give requests identical to the direct mapper", async () => {
  const h = home();
  const r = root();
  const fixtures: string[][] = [
    ["check", "src/main.skott"],
    ["build", "src/lib.skott", "--json"],
    ["config-get", "jeeves.model"],
    ["lookup-lemma", "Nat.add_comm"],
    ["doctor"],
    ["version"],
    ["audit"],
    ["pending", "src/main.skott"],
    [
      "remote-run",
      "check",
      "src/main.skott",
      "--mode",
      "unproved",
      "--job",
      "j1",
      "--session",
      "s1",
    ],
    ["setup", "--yes"],
  ];
  for (const argv of fixtures) {
    const captured: PolicyRequest[] = [];
    const c = capture();
    const code = await main(["please", "--yes"], {
      env: { HOME: h },
      cwd: r,
      jeevesExecute: async (req) => {
        captured.push(req);
        return 0;
      },
      jeevesNextDecision: scripted([cmd(argv)]),
      jeevesNlCommandLabel: "stable", // E04-S05: pin duty
      gate: gate(),
      ...c,
    });
    const direct = argvToPolicyRequest(argv, { actor: "jeeves", projectRoot: r, yes: true });
    assert.equal(direct.ok, true, JSON.stringify(argv));
    if (!direct.ok) continue;
    assert.equal(code, 0, `${JSON.stringify(argv)}: ${JSON.stringify(c.err)}`);
    assert.equal(captured.length, 1, `${JSON.stringify(argv)} executed once (exit ${code})`);
    assert.deepEqual(
      captured[0],
      direct.request,
      `CLI entry identical for ${JSON.stringify(argv)}`,
    );
  }
});
