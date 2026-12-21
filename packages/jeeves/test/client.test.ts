import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  decide,
  flatDecisionJsonSchema,
  fullDecisionJsonSchema,
  JeevesUnavailableError,
} from "../src/index.ts";

interface CapturedRequest {
  method: string | undefined;
  url: string | undefined;
  body: Record<string, any>;
}

const VALID = { kind: "command", rationale: "user asked to check", argv: ["check", "main.skott"] };

function startFakeServer(
  handler: (req: CapturedRequest, res: ServerResponse) => void,
): Promise<{ base: string; requests: CapturedRequest[]; close: () => Promise<void> }> {
  const requests: CapturedRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      let body: Record<string, any> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any>;
      } catch {
        body = {};
      }
      const captured: CapturedRequest = { method: req.method, url: req.url, body };
      requests.push(captured);
      handler(captured, res);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        base: `http://127.0.0.1:${port}/v1`,
        requests,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

function replyDecision(res: ServerResponse, content: unknown): void {
  const text = typeof content === "string" ? content : JSON.stringify(content);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { content: text } }] }));
}

test("AC1: POST {endpoint}/chat/completions with response_format json_schema, config temperature/model, plain fetch", async () => {
  const fake = await startFakeServer((_req, res) => replyDecision(res, VALID));
  try {
    const decision = await decide("check my project", {
      endpoint: fake.base,
      model: "test-model",
      temperature: 0.25,
    });
    assert.equal(decision.kind, "command");
    assert.deepEqual(decision.argv, ["check", "main.skott"]);
    assert.equal(fake.requests.length, 1);
    const req = fake.requests[0]!;
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.body.model, "test-model");
    assert.equal(req.body.temperature, 0.25, "temperature comes from [jeeves] config");
    assert.equal(req.body.response_format.type, "json_schema");
    assert.ok(
      "oneOf" in (req.body.response_format.json_schema.schema as object),
      "full schema carries oneOf",
    );
    assert.match(JSON.stringify(req.body.messages), /check my project/);
  } finally {
    await fake.close();
  }
});

test("AC1: endpoint without trailing path still gets /chat/completions appended; temperature defaults to 0", async () => {
  const fake = await startFakeServer((_req, res) =>
    replyDecision(res, { kind: "refuse", rationale: "nope" }),
  );
  try {
    const decision = await decide("anything", { endpoint: `${fake.base}/`, model: "m" });
    assert.equal(decision.kind, "refuse");
    assert.equal(fake.requests[0]?.url, "/v1/chat/completions");
    assert.equal(fake.requests[0]?.body.temperature, 0);
  } finally {
    await fake.close();
  }
});

test("AC1a: server rejecting oneOf degrades to flat schema + zod validation", async () => {
  const fake = await startFakeServer((req, res) => {
    const schemaText = JSON.stringify(req.body.response_format?.json_schema?.schema ?? {});
    if (schemaText.includes("oneOf")) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "oneOf is not supported" }));
      return;
    }
    replyDecision(res, VALID);
  });
  try {
    const decision = await decide("check it", { endpoint: fake.base, model: "m", temperature: 0 });
    assert.equal(decision.kind, "command", "flat-schema reply still validated and accepted");
    assert.equal(fake.requests.length, 2, "one rejection + one flat attempt");
    const firstSchema = JSON.stringify(fake.requests[0]!.body.response_format.json_schema.schema);
    const secondSchema = JSON.stringify(fake.requests[1]!.body.response_format.json_schema.schema);
    assert.ok(firstSchema.includes("oneOf"), "first attempt used the full schema");
    assert.ok(!secondSchema.includes("oneOf"), "fallback schema has no oneOf");
    assert.ok(!secondSchema.includes("minItems"), "fallback schema has no minItems");
    assert.ok(!secondSchema.includes("pattern"), "fallback schema has no pattern");
  } finally {
    await fake.close();
  }
});

test("schema helpers: full carries oneOf, flat carries no oneOf/minItems/pattern", () => {
  const full = JSON.stringify(fullDecisionJsonSchema());
  const flat = JSON.stringify(flatDecisionJsonSchema());
  assert.ok(full.includes("oneOf"));
  assert.ok(!flat.includes("oneOf") && !flat.includes("minItems") && !flat.includes("pattern"));
});

test("AC3: invalid JSON twice -> refuse, exactly 2 calls, never repaired", async () => {
  const fake = await startFakeServer((_req, res) => replyDecision(res, "this is not json {{{"));
  try {
    const decision = await decide("check it", { endpoint: fake.base, model: "m", temperature: 0 });
    assert.equal(decision.kind, "refuse");
    assert.equal(fake.requests.length, 2, "exactly one retry");
  } finally {
    await fake.close();
  }
});

test("AC3: schema-invalid JSON twice -> refuse, exactly 2 calls", async () => {
  const fake = await startFakeServer((_req, res) =>
    replyDecision(res, { kind: "bogus-kind", rationale: "x" }),
  );
  try {
    const decision = await decide("check it", { endpoint: fake.base, model: "m", temperature: 0 });
    assert.equal(decision.kind, "refuse");
    assert.equal(fake.requests.length, 2);
  } finally {
    await fake.close();
  }
});

test("AC3 boundary: first reply invalid, retry valid -> accepted decision, 2 calls", async () => {
  let n = 0;
  const fake = await startFakeServer((_req, res) => {
    n++;
    replyDecision(res, n === 1 ? "garbage" : VALID);
  });
  try {
    const decision = await decide("check it", { endpoint: fake.base, model: "m", temperature: 0 });
    assert.equal(decision.kind, "command");
    assert.equal(fake.requests.length, 2);
  } finally {
    await fake.close();
  }
});

test("AC2 client half: closed port -> JeevesUnavailableError", async () => {
  const fake = await startFakeServer((_req, res) => replyDecision(res, VALID));
  const base = fake.base;
  await fake.close();
  await assert.rejects(
    decide("check it", { endpoint: base, model: "m", timeoutMs: 2000 }),
    JeevesUnavailableError,
  );
});

test("boundaries: empty ask, bad temperature and missing model throw before any request", async () => {
  const fake = await startFakeServer((_req, res) => replyDecision(res, VALID));
  try {
    await assert.rejects(decide("  ", { endpoint: fake.base, model: "m" }), JeevesUnavailableError);
    await assert.rejects(
      decide("hi", { endpoint: fake.base, model: "m", temperature: 3 }),
      JeevesUnavailableError,
    );
    await assert.rejects(
      decide("hi", { endpoint: fake.base, model: "m", temperature: Number.NaN }),
      JeevesUnavailableError,
    );
    await assert.rejects(decide("hi", { endpoint: fake.base, model: "" }), JeevesUnavailableError);
    await assert.rejects(
      decide("hi", { endpoint: "not a url", model: "m" }),
      JeevesUnavailableError,
    );
    assert.equal(fake.requests.length, 0, "no request reached the server");
  } finally {
    await fake.close();
  }
});

test("AC1 grep: no vendor SDK import and no runtime-specific client code in jeeves src", () => {
  const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files = readdirSync(srcDir).filter((f) => f.endsWith(".ts"));
  assert.ok(files.length > 0);
  for (const file of files) {
    const text = readFileSync(join(srcDir, file), "utf8");
    assert.ok(
      !/from\s+["'][^"']*(ollama|openai|anthropic|llama)[^"']*["']/i.test(text),
      `${file}: vendor SDK import`,
    );
    assert.ok(!/node:child_process/.test(text), `${file}: child_process forbidden in jeeves`);
    const lower = text.toLowerCase();
    for (const needle of [
      "ollama",
      "llama.cpp",
      "llamacpp",
      "/api/generate",
      "/api/chat",
      "127.0.0.1:11434/api",
    ]) {
      assert.ok(!lower.includes(needle), `${file}: runtime-specific code marker ${needle}`);
    }
  }
});
