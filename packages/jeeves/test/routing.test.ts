/**
 * E04-S05 AC5: narrowed command-enum + slot-filling decoding.
 * The builder (slotsToArgv) is pure and deterministic: argv order,
 * flag spelling and --yes tokens come from code, never the model.
 * Every command family is exercised at a non-default slot value,
 * plus the reject paths (unknown command, missing required slot,
 * unsafe token) that must throw so decide() rejects + retries.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  NL_COMMAND_DUTY,
  NL_COMMAND_MODEL_DIGEST,
  NL_COMMAND_MODEL_FILE,
  NlCommandModelMismatchError,
  JeevesUnavailableError,
  assertPinnedNlCommandModel,
  decide,
  isPinnedNlCommandModel,
  narrowedRoutingJsonSchema,
  nlCommandDutyLabelForModel,
  slotsToArgv,
} from "../src/index.ts";

test("slotsToArgv: core commands assemble in canonical order", () => {
  assert.deepEqual(
    slotsToArgv({
      command: "check",
      rationale: "r",
      path: "src/lib.skott",
      mode: "proved",
      quiet: true,
    }),
    ["check", "src/lib.skott", "--mode", "proved", "--quiet"],
  );
  assert.deepEqual(
    slotsToArgv({ command: "build", rationale: "r", path: "src/lib.skott", json: true }),
    ["build", "src/lib.skott", "--json"],
  );
  assert.deepEqual(slotsToArgv({ command: "bench", rationale: "r" }), ["bench"]);
  assert.deepEqual(
    slotsToArgv({ command: "translate", rationale: "r", path: "src/old.skott", mode: "unproved" }),
    ["translate", "src/old.skott", "--mode", "unproved"],
  );
});

test("slotsToArgv: prose project path normalises to the documented default", () => {
  assert.deepEqual(
    slotsToArgv({ command: "check", rationale: "r", path: "my project", mode: "proved" }),
    ["check", "src/main.skott", "--mode", "proved"],
  );
});

test("slotsToArgv: discovery, doctor and bare commands", () => {
  assert.deepEqual(slotsToArgv({ command: "lookup-lemma", rationale: "r", name: "Nat.mul_comm" }), [
    "lookup-lemma",
    "Nat.mul_comm",
  ]);
  assert.deepEqual(slotsToArgv({ command: "lookup-contract", rationale: "r", name: "evalExpr" }), [
    "lookup-contract",
    "evalExpr",
  ]);
  assert.deepEqual(slotsToArgv({ command: "doctor", rationale: "r", quiet: true }), [
    "doctor",
    "--quiet",
  ]);
  assert.deepEqual(slotsToArgv({ command: "version", rationale: "r" }), ["version"]);
  assert.deepEqual(slotsToArgv({ command: "mcp", rationale: "r" }), ["mcp"]);
  assert.deepEqual(slotsToArgv({ command: "audit", rationale: "r" }), ["audit"]);
});

test("slotsToArgv: ask-first commands always gain --yes from code", () => {
  assert.deepEqual(slotsToArgv({ command: "init", rationale: "r" }), ["init", "--yes"]);
  assert.deepEqual(slotsToArgv({ command: "setup", rationale: "r" }), ["setup", "--yes"]);
  assert.deepEqual(
    slotsToArgv({ command: "config-set", rationale: "r", key: "jeeves.temperature", value: "0" }),
    ["config-set", "jeeves.temperature", "0", "--yes"],
  );
  assert.deepEqual(slotsToArgv({ command: "config-get", rationale: "r", key: "jeeves.endpoint" }), [
    "config-get",
    "jeeves.endpoint",
  ]);
});

test("slotsToArgv: remote-run always ends --mode/--job/--session with dev defaults", () => {
  assert.deepEqual(
    slotsToArgv({
      command: "remote-run",
      rationale: "r",
      inner: "check",
      path: "src/main.skott",
      mode: "proved",
    }),
    [
      "remote-run",
      "check",
      "src/main.skott",
      "--mode",
      "proved",
      "--job",
      "job-eval-1",
      "--session",
      "sess-eval-1",
    ],
  );
  assert.deepEqual(
    slotsToArgv({
      command: "remote-run",
      rationale: "r",
      inner: "build",
      path: "src/app.skott",
      mode: "unproved",
      jobId: "job-x",
      sessionId: "sess-y",
    }),
    [
      "remote-run",
      "build",
      "src/app.skott",
      "--mode",
      "unproved",
      "--job",
      "job-x",
      "--session",
      "sess-y",
    ],
  );
});

test("slotsToArgv: remote-tail session and host forms, since validated", () => {
  assert.deepEqual(
    slotsToArgv({
      command: "remote-tail",
      rationale: "r",
      sessionId: "sess-eval-1",
      jobId: "job-eval-1",
      since: "4",
    }),
    ["remote-tail", "--session", "sess-eval-1", "--job", "job-eval-1", "--since", "4"],
  );
  assert.deepEqual(
    slotsToArgv({
      command: "remote-tail",
      rationale: "r",
      remote: "r38",
      sessionDir: "sessions/sess-eval-2",
      jobId: "job-eval-2",
    }),
    [
      "remote-tail",
      "--remote",
      "r38",
      "--session-dir",
      "sessions/sess-eval-2",
      "--job",
      "job-eval-2",
    ],
  );
});

test("slotsToArgv: reject paths throw (unknown command, missing slot, unsafe token, bad mode)", () => {
  assert.throws(() => slotsToArgv({ command: "rm", rationale: "r" }), /outside the closed list/);
  assert.throws(() => slotsToArgv({ command: "lookup", rationale: "r" }), /name is required/);
  assert.throws(
    () => slotsToArgv({ command: "check", rationale: "r", path: "src/a.skott; rm -rf ~" }),
    /unsafe token/,
  );
  assert.throws(
    () => slotsToArgv({ command: "check", rationale: "r", path: "src/a.skott", mode: "maybe" }),
    /mode must be/,
  );
  assert.throws(
    () =>
      slotsToArgv({ command: "remote-run", rationale: "r", path: "src/a.skott", mode: "proved" }),
    /requires inner/,
  );
  assert.throws(
    () =>
      slotsToArgv({
        command: "remote-tail",
        rationale: "r",
        sessionDir: "sessions/s",
        sessionId: "sess-s",
      }),
    /not both/,
  );
  assert.throws(
    () => slotsToArgv({ command: "remote-tail", rationale: "r", since: "4x" }),
    /since must be digits/,
  );
});

test("narrowed schema is a flat slots object over the closed command enum", () => {
  const schema = narrowedRoutingJsonSchema() as {
    properties: { command: { enum: string[] } };
  };
  assert.equal(schema.properties.command.enum.length, 21);
  assert.ok(schema.properties.command.enum.includes("config-get"));
  assert.ok(!schema.properties.command.enum.includes("remote-env"));
});

function fakeFetch(reply: unknown, bodies: Record<string, unknown>[]) {
  return (async (_url: unknown, init?: { body?: string }) => {
    bodies.push(JSON.parse(init?.body ?? "{}") as Record<string, unknown>);
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

test("AC5 narrowed decide(): slots reply assembles to a validated command decision", async () => {
  const bodies: Record<string, unknown>[] = [];
  const decision = await decide(
    "check my project in proved mode",
    { endpoint: "http://127.0.0.1:9/v1", model: "m", temperature: 0 },
    {
      routing: "narrowed",
      fetchFn: fakeFetch(
        {
          kind: "command",
          command: "check",
          path: "my project",
          mode: "proved",
          rationale: "check it",
        },
        bodies,
      ),
    },
  );
  assert.deepEqual(decision, {
    kind: "command",
    argv: ["check", "src/main.skott", "--mode", "proved"],
    rationale: "check it",
  });
  const schema = (
    bodies[0]!.response_format as { json_schema: { schema: { properties: { command: unknown } } } }
  ).json_schema.schema;
  assert.ok(schema.properties.command !== undefined, "narrowed enum schema was sent");
  const messages = bodies[0]!.messages as { content: string }[];
  assert.ok(messages[0]!.content.includes("NARROWED MODE"), "narrowed system addition sent");
});

test("AC5 narrowed decide(): unplaceable slots are rejected, retried once, then refuse", async () => {
  const bodies: Record<string, unknown>[] = [];
  const decision = await decide(
    "delete everything",
    { endpoint: "http://127.0.0.1:9/v1", model: "m", temperature: 0 },
    {
      routing: "narrowed",
      fetchFn: fakeFetch(
        { kind: "command", command: "shell", path: "x", rationale: "bad" },
        bodies,
      ),
    },
  );
  assert.equal(decision.kind, "refuse");
  assert.equal(bodies.length, 2, "exactly one retry");
});

test("AC6 runtime binding: only the pinned model file (or its tag stem) matches", () => {
  assert.equal(isPinnedNlCommandModel(NL_COMMAND_MODEL_FILE), true);
  assert.equal(isPinnedNlCommandModel(NL_COMMAND_MODEL_FILE.replace(/\.gguf$/, "")), true);
  assert.equal(isPinnedNlCommandModel("qwen2.5-0.5b-instruct-q4_k_m"), false);
  assert.equal(isPinnedNlCommandModel("test-model"), false);
  assert.equal(isPinnedNlCommandModel(""), false);
  assert.equal(isPinnedNlCommandModel(undefined), false);
  assert.equal(isPinnedNlCommandModel(42), false);
  assert.throws(() => assertPinnedNlCommandModel("other-model"), NlCommandModelMismatchError);
  assert.doesNotThrow(() => assertPinnedNlCommandModel(NL_COMMAND_MODEL_FILE));
});

test("AC6 runtime binding: duty label downgrades to experimental off the pinned model", () => {
  assert.equal(nlCommandDutyLabelForModel(NL_COMMAND_MODEL_FILE), NL_COMMAND_DUTY.label);
  assert.equal(nlCommandDutyLabelForModel("some-other-model"), "experimental");
  assert.equal(nlCommandDutyLabelForModel(undefined), "experimental");
});

test("AC6 runtime binding: decide(requirePinned) refuses before any request on mismatch, proceeds on match", async () => {
  const bodies: Record<string, unknown>[] = [];
  await assert.rejects(
    decide(
      "check my project in proved mode",
      { endpoint: "http://127.0.0.1:9/v1", model: "other-model", temperature: 0 },
      {
        requirePinnedNlCommandModel: true,
        fetchFn: fakeFetch({ kind: "command", argv: ["check"], rationale: "r" }, bodies),
      },
    ),
    JeevesUnavailableError,
  );
  assert.equal(bodies.length, 0, "no request sent under a mismatched model");
  const decision = await decide(
    "check my project in proved mode",
    {
      endpoint: "http://127.0.0.1:9/v1",
      model: NL_COMMAND_MODEL_FILE.replace(/\.gguf$/, ""),
      temperature: 0,
    },
    {
      requirePinnedNlCommandModel: true,
      fetchFn: fakeFetch(
        { kind: "command", argv: ["check", "src/main.skott", "--mode", "proved"], rationale: "r" },
        bodies,
      ),
    },
  );
  assert.equal(decision.kind, "command");
  assert.equal(bodies.length, 1);
});

test("AC6: stable-duty digest is the pinned 64-hex GGUF sha256, never a tag", () => {
  assert.match(NL_COMMAND_MODEL_DIGEST, /^[0-9a-f]{64}$/);
  assert.equal(
    NL_COMMAND_MODEL_DIGEST,
    "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e",
  );
});

test("duty verdict: exported constant matches docs/gates/E04-duty-verdicts.json exactly", () => {
  const path = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../docs/gates/E04-duty-verdicts.json",
  );
  const file = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  assert.equal(file.schemaVersion, 1);
  assert.deepEqual(file.duties, {
    "nl-command": {
      label: NL_COMMAND_DUTY.label,
      evidence: NL_COMMAND_DUTY.evidence,
      heldOut: NL_COMMAND_DUTY.heldOut,
    },
  });
});
