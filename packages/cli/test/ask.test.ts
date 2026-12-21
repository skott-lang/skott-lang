import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultGateSeams, type GateSeams } from "../../policy-sandbox/src/index.ts";
import { parseArgv } from "../src/argv.ts";
import { EXIT_CODES } from "../src/exit-codes.ts";
import { main } from "../src/index.ts";
import { runConfigCommand } from "../src/config.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";

function fakeGate(over: Partial<GateSeams> = {}): GateSeams {
  return {
    ...defaultGateSeams(),
    stdinIsTTY: true,
    stdoutIsTTY: true,
    openDevTty: () => true,
    promptYes: () => "yes\n",
    getEuid: () => 1001,
    hostname: () => "testhost",
    sandboxAvailable: () => false,
    now: () => new Date().toISOString(),
    writeStderr: () => {},
    ...over,
  };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, writeOut: (t: string) => out.push(t), writeErr: (t: string) => err.push(t) };
}

function homeWithJeeves(endpoint: string): string {
  const home = mkdtempSync(join(tmpdir(), "skott-home-ask-"));
  mkdirSync(join(home, ".config", "skott"), { recursive: true });
  writeFileSync(
    join(home, ".config", "skott", "config.toml"),
    `[jeeves]\nendpoint = "${endpoint}"\nmodel = "test-model"\ntemperature = 0\n`,
  );
  return home;
}

interface FakeServer {
  base: string;
  requests: Record<string, any>[];
  connections: () => number;
  close: () => Promise<void>;
}

function startFakeServer(
  reply: (req: Record<string, any>, res: ServerResponse) => void,
): Promise<FakeServer> {
  const requests: Record<string, any>[] = [];
  let connections = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      let body: Record<string, any> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any>;
      } catch {
        body = {};
      }
      requests.push(body);
      reply(body, res);
    });
  });
  server.on("connection", () => {
    connections++;
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        base: `http://127.0.0.1:${port}/v1`,
        requests,
        connections: () => connections,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

function decisionReply(content: unknown) {
  return (_req: Record<string, any>, res: ServerResponse): void => {
    const text = typeof content === "string" ? content : JSON.stringify(content);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: text } }] }));
  };
}

test("argv: a non-command first positional is the Jeeves ask, joined; known commands unchanged (AC2 entry)", () => {
  const ask = parseArgv(["check my project", "in proved mode"]);
  assert.equal(ask.command, "ask");
  assert.equal(ask.ask, "check my project in proved mode");
  const check = parseArgv(["check", "main.rt"]);
  assert.equal(check.command, "check");
  assert.deepEqual(check.paths, ["main.rt"]);
  assert.equal(parseArgv(["--json", "check it"]).command, "ask");
});

test("AC2: no [jeeves] config -> plain-command suggestions + setup help, exit 3, line starting try:", async () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-none-"));
  const c = capture();
  const code = await main(["check my project"], { env: { HOME: home }, gate: fakeGate(), ...c });
  assert.equal(code, EXIT_CODES.envMissing);
  const all = [...c.out, ...c.err];
  assert.ok(
    all.some((l) => l.startsWith("try:")),
    `expected a line starting try: in ${JSON.stringify(all)}`,
  );
  assert.match(all.join("\n"), /skott config set jeeves\.endpoint/);
  assert.match(all.join("\n"), /try: skott check/);
});

test("AC2: closed-port endpoint -> suggestions + setup help, exit 3, line starting try:", async () => {
  const fake = await startFakeServer(decisionReply({ kind: "refuse", rationale: "x" }));
  const base = fake.base;
  await fake.close();
  const home = homeWithJeeves(base);
  const c = capture();
  const code = await main(["check my project"], { env: { HOME: home }, gate: fakeGate(), ...c });
  assert.equal(code, 3);
  const all = [...c.out, ...c.err];
  assert.ok(
    all.some((l) => l.startsWith("try:")),
    `expected try: line in ${JSON.stringify(all)}`,
  );
  assert.match(all.join("\n"), /unreachable/);
  assert.match(all.join("\n"), /skott config set jeeves\.model/);
});

test("ask happy path: valid decision printed, exactly the configured endpoint contacted once (AC1/AC2)", async () => {
  const fake = await startFakeServer(
    decisionReply({ kind: "command", rationale: "check requested", argv: ["check", "main.skott"] }),
  );
  try {
    const home = homeWithJeeves(fake.base);
    const root = mkdtempSync(join(tmpdir(), "skott-proj-askhappy-"));
    let executed = 0;
    const c = capture();
    // E04-S02: the execution loop now dispatches through the injected
    // executor seam (production: main() re-dispatch); a fake executor
    // keeps this S01 assertion about the endpoint round trip.
    const code = await main(["check my project"], {
      env: { HOME: home },
      gate: fakeGate(),
      cwd: root,
      jeevesExecute: async () => {
        executed++;
        return 0;
      },
      jeevesNlCommandLabel: "stable", // E04-S05: pin duty
      ...c,
    });
    assert.equal(code, 0);
    assert.equal(executed, 1, "confirmed beyond-read command executed exactly once");
    assert.match(c.out.join("\n"), /"kind":"command"/);
    assert.equal(fake.requests.length, 1);
    assert.equal(
      fake.requests[0]?.temperature,
      0,
      "bare-numeric temperature = 0 read from config.toml",
    );
    assert.equal(fake.requests[0]?.model, "test-model");
    assert.equal(fake.requests[0]?.response_format?.type, "json_schema");
  } finally {
    await fake.close();
  }
});

test("AC3 CLI half: invalid replies twice -> refuse printed, exactly 2 endpoint calls", async () => {
  const fake = await startFakeServer(decisionReply("not json"));
  try {
    const home = homeWithJeeves(fake.base);
    const c = capture();
    const code = await main(["do a thing"], { env: { HOME: home }, gate: fakeGate(), ...c });
    assert.equal(code, 0);
    assert.match(c.out.join("\n"), /refused:/);
    assert.equal(fake.requests.length, 2);
  } finally {
    await fake.close();
  }
});

test("AC4: check with a configured-but-unused jeeves endpoint makes ZERO model connections", async () => {
  const fake = await startFakeServer(decisionReply({ kind: "refuse", rationale: "x" }));
  try {
    const home = homeWithJeeves(fake.base);
    const root = mkdtempSync(join(tmpdir(), "skott-proj-ask4-"));
    writeFileSync(
      join(root, "skott.toml"),
      `[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n`,
    );
    writeFileSync(join(root, "main.rt"), "fn main() {}");
    const c = capture();
    const code = await main(["check", "--dry-run", "main.rt"], {
      platform: "linux",
      cwd: root,
      env: { HOME: home, SKOTT_COMPILER_TREE: root, PATH: "/usr/bin:/bin" },
      gate: fakeGate(),
      ...c,
    });
    assert.equal(code, 0, `dry-run check: ${c.err.join("\n")}`);
    assert.equal(fake.connections(), 0, "check must never contact the model endpoint");
    assert.equal(fake.requests.length, 0);
  } finally {
    await fake.close();
  }
});

test("ask + --unsafe-no-sandbox: policy refusal exit 4, audited without raw ask text, zero endpoint calls", async () => {
  const fake = await startFakeServer(decisionReply({ kind: "refuse", rationale: "x" }));
  try {
    const home = homeWithJeeves(fake.base);
    const root = mkdtempSync(join(tmpdir(), "skott-proj-askunsafe-"));
    const c = capture();
    const secretAsk = "check PROBESECRET123 project";
    const code = await main([secretAsk, "--unsafe-no-sandbox"], {
      cwd: root,
      env: { HOME: home },
      gate: fakeGate(),
      ...c,
    });
    assert.equal(code, 4);
    assert.equal(fake.connections(), 0);
    const { readFileSync, existsSync } = await import("node:fs");
    const auditPath = join(root, ".skott", "audit.log");
    if (existsSync(auditPath)) {
      assert.ok(
        !readFileSync(auditPath, "utf8").includes("PROBESECRET123"),
        "raw ask text must never reach audit.log",
      );
    }
  } finally {
    await fake.close();
  }
});

test("config: jeeves.temperature set/get round-trips; out-of-range refused (AC1 config)", () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-temp-"));
  assert.equal(
    runConfigCommand({ paths: ["set", "jeeves.temperature", "0"], homeDir: home }).exit,
    0,
  );
  assert.equal(
    runConfigCommand({ paths: ["set", "jeeves.temperature", "0.5"], homeDir: home }).exit,
    0,
  );
  assert.equal(runConfigCommand({ paths: ["get", "jeeves.temperature"], homeDir: home }).exit, 0);
  assert.equal(
    runConfigCommand({ paths: ["set", "jeeves.temperature", "3"], homeDir: home }).exit,
    2,
  );
  assert.equal(
    runConfigCommand({ paths: ["set", "jeeves.temperature", "warm"], homeDir: home }).exit,
    2,
  );
});
