import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultGateSeams, type GateSeams } from "../../policy-sandbox/src/index.ts";
import type {
  Decision,
  LlmCompletionRequest,
  LlmCompletionResult,
  LlmProvider,
} from "../../protocol/src/index.ts";
import { readEscalationSettings, runAskCommand } from "../src/ask.ts";
import { runConfigCommand } from "../src/config.ts";
import { readProjectEscalationAllow } from "../src/pin.ts";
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

class StubProvider implements LlmProvider {
  readonly provider = "stub-cloud";
  readonly modelSnapshotId = "stub-snapshot-2026-01-01";
  readonly temperature = 0;
  requests: LlmCompletionRequest[] = [];
  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    this.requests.push(request);
    return {
      text: "stub reply",
      toolCalls: [],
      usage: {
        inputTokens: 9,
        outputTokens: 4,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
      },
      modelSnapshotId: this.modelSnapshotId,
      temperature: this.temperature,
    };
  }
}

function home(extra = ""): string {
  const dir = mkdtempSync(join(tmpdir(), "skott-home-esc-"));
  mkdirSync(join(dir, ".config", "skott"), { recursive: true });
  writeFileSync(
    join(dir, ".config", "skott", "config.toml"),
    `[jeeves]\nendpoint = "http://127.0.0.1:1/v1"\nmodel = "test-model"\ntemperature = 0\n${extra}`,
  );
  return dir;
}

function root(): string {
  return mkdtempSync(join(tmpdir(), "skott-proj-esc-"));
}

const esc: Decision = {
  kind: "escalate",
  rationale: "too hard locally",
  reason: "insufficient-context",
};

function scripted(decisions: (Decision | null)[]) {
  let i = 0;
  return async (): Promise<Decision | null> => (i < decisions.length ? decisions[i++]! : null);
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

test("AC1/AC3 via CLI main: no --yes no-TTY sends 0 (exit 4, preview shown); --yes sends exactly 1", async () => {
  const h = home('[escalation]\nprovider = "stub-cloud"\n');
  const r = root();
  try {
    const stub = new StubProvider();
    const c1 = capture();
    const code1 = await main(["fix this proof"], {
      env: { HOME: h },
      cwd: r,
      jeevesEscalationProvider: stub,
      jeevesNextDecision: scripted([esc]),
      gate: gate(),
      ...c1,
    });
    assert.equal(code1, 4, "no-TTY without --yes denied exit 4 (AC3)");
    assert.equal(stub.requests.length, 0, "0 requests without --yes");
    const preview = c1.out.find((l) => l.startsWith("escalate preview:"));
    assert.ok(preview !== undefined, `preview shown: ${JSON.stringify(c1.out)}`);
    assert.ok(preview.includes("stub-cloud"), "preview names provider");
    assert.ok(preview.includes("estimate"), "preview labels estimate (AC1b)");

    const stub2 = new StubProvider();
    const c2 = capture();
    const code2 = await main(["fix this proof", "--yes"], {
      env: { HOME: h },
      cwd: r,
      jeevesEscalationProvider: stub2,
      jeevesNextDecision: scripted([esc]),
      gate: gate(),
      ...c2,
    });
    assert.equal(code2, 0);
    assert.equal(stub2.requests.length, 1, "exactly 1 request with --yes");
    assert.equal(
      stub2.requests[0]?.messages[0]?.content,
      "fix this proof",
      "ask text is the payload by default",
    );
  } finally {
    rmSync(h, { recursive: true, force: true });
    rmSync(r, { recursive: true, force: true });
  }
});

test("AC1: per-project skott.toml [escalation] allow = true sends without --yes; absent/invalid allow does not", async () => {
  const h = home('[escalation]\nprovider = "stub-cloud"\n');
  const r = root();
  try {
    assert.equal(readProjectEscalationAllow(r), false, "no skott.toml: allow off (fail closed)");
    writeFileSync(
      join(r, "skott.toml"),
      '[compiler]\nrepo = "https://example.invalid/r"\nrev = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"\nsha256 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"\n[escalation]\nallow = true\n',
    );
    assert.equal(readProjectEscalationAllow(r), true);
    const stub = new StubProvider();
    const code = await main(["fix this proof"], {
      env: { HOME: h },
      cwd: r,
      jeevesEscalationProvider: stub,
      jeevesNextDecision: scripted([esc]),
      gate: gate(),
      ...capture(),
    });
    assert.equal(code, 0, "project allow sends with no TTY and no --yes");
    assert.equal(stub.requests.length, 1);

    writeFileSync(join(r, "skott.toml"), "[escalation]\nallow = maybe\n");
    assert.equal(readProjectEscalationAllow(r), false, "invalid allow value reads as off");
    const stub2 = new StubProvider();
    const code2 = await main(["fix this proof"], {
      env: { HOME: h },
      cwd: r,
      jeevesEscalationProvider: stub2,
      jeevesNextDecision: scripted([esc]),
      gate: gate(),
      ...capture(),
    });
    assert.equal(code2, 4);
    assert.equal(stub2.requests.length, 0);
  } finally {
    rmSync(h, { recursive: true, force: true });
    rmSync(r, { recursive: true, force: true });
  }
});

test("AC2 via CLI: planted key in env named by escalation.apiKeyEnv never reaches .skott/ or the config dir", async () => {
  const PLANTED = "sk-planted-cli-key-abcdef0123456789";
  const h = home('[escalation]\nprovider = "stub-cloud"\napiKeyEnv = "PLANTED_CLI_KEY"\n');
  const r = root();
  try {
    // No endpoint/model configured: the loop must fail closed (exit 3) after --yes and write nothing secret.
    const c = capture();
    const code = await runAskCommand("fix this proof", {
      homeDir: h,
      env: { HOME: h, PLANTED_CLI_KEY: PLANTED },
      projectRoot: r,
      gate: gate(),
      yes: true,
      nextDecision: scripted([esc]),
      ...c,
    });
    assert.equal(code, 3, "no escalation endpoint/model configured: exit 3, nothing sent");
    assert.ok(
      c.out.some((l) => l.startsWith("escalate preview:")),
      "preview still shown",
    );
    const searched = [...walk(join(r, ".skott")), ...walk(join(h, ".config", "skott"))];
    assert.ok(searched.length > 0);
    for (const file of searched) {
      assert.ok(
        !readFileSync(file, "utf8").includes(PLANTED),
        `${file} must not contain the planted key`,
      );
    }
    for (const line of [...c.out, ...c.err])
      assert.ok(!line.includes(PLANTED), "key never in output");
    const settings = readEscalationSettings(h);
    assert.equal(settings.status, "ok");
    if (settings.status === "ok")
      assert.equal(
        settings.settings.apiKeyEnv,
        "PLANTED_CLI_KEY",
        "config holds only the env NAME",
      );
  } finally {
    rmSync(h, { recursive: true, force: true });
    rmSync(r, { recursive: true, force: true });
  }
});

test("config: escalation endpoint/model/temperature round-trip and validate (E04-S07 wiring)", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-home-esccfg-"));
  try {
    assert.equal(
      runConfigCommand({
        paths: ["set", "escalation.endpoint", "https://provider.invalid/v1"],
        homeDir: dir,
      }).exit,
      0,
    );
    assert.equal(
      runConfigCommand({
        paths: ["set", "escalation.model", "stub-snapshot-2026-01-01"],
        homeDir: dir,
      }).exit,
      0,
    );
    assert.equal(
      runConfigCommand({ paths: ["set", "escalation.temperature", "0.5"], homeDir: dir }).exit,
      0,
    );
    assert.equal(
      runConfigCommand({ paths: ["set", "escalation.endpoint", "not a url"], homeDir: dir }).exit,
      2,
    );
    assert.equal(
      runConfigCommand({ paths: ["set", "escalation.temperature", "9"], homeDir: dir }).exit,
      2,
    );
    assert.equal(
      runConfigCommand({ paths: ["set", "escalation.model", "two words"], homeDir: dir }).exit,
      2,
    );
    const settings = readEscalationSettings(dir);
    assert.equal(settings.status, "ok");
    if (settings.status === "ok") {
      assert.equal(settings.settings.endpoint, "https://provider.invalid/v1");
      assert.equal(settings.settings.model, "stub-snapshot-2026-01-01");
      assert.equal(settings.settings.temperature, 0.5);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
