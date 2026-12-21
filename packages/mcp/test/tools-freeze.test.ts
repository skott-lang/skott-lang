// E03-S08 AC5/AC6: the frozen tool snapshots in
// packages/protocol/snapshots/tools/ equal what clients see on
// tools/list (8 listed tools); skott_translate is frozen but
// unlisted until E08. A live-list drift fails here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SKOTT_TOOL_NAMES } from "../../protocol/src/index.ts";
import { createSkottMcpServer } from "../src/server.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOLS_DIR = join(HERE, "..", "..", "protocol", "snapshots", "tools");
const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = stable((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

test("AC5: live tools/list canonically equals snapshots/tools/*.json for the 8 listed tools; translate frozen but unlisted", async () => {
  const server = createSkottMcpServer({
    projectRoot: HERE,
    info: { skottVersion: "0.1.0", schemaVersion: 1, compilerRev: REV, edition: "0.1" },
    check: async () => ({ diagnostics: [], artifacts: [], accepted: true, exit: 0 }),
    build: async () => ({ diagnostics: [], artifacts: [], ok: true, exit: 0 }),
    lemmaSearcher: { search: () => [] },
  });
  const client = new Client({ name: "freeze-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const listed = (await client.listTools()).tools;
    assert.equal(listed.length, 8, "8 listed tools (translate unlisted until E08)");
    assert.ok(!listed.some((t) => t.name === "skott_translate"), "translate stays unlisted");
    for (const tool of listed) {
      const frozen = JSON.parse(
        readFileSync(join(TOOLS_DIR, `${tool.name}.json`), "utf8"),
      ) as unknown;
      // The SDK client materializes undefined-valued optional keys;
      // the wire form (JSON round-trip) is what clients see.
      const wireTool = JSON.parse(JSON.stringify(tool)) as unknown;
      assert.deepEqual(
        stable(wireTool),
        stable(frozen),
        `${tool.name}: live tools/list drifted from the frozen snapshot`,
      );
    }
    const translate = JSON.parse(readFileSync(join(TOOLS_DIR, "skott_translate.json"), "utf8")) as {
      name: string;
      inputSchema: { properties: Record<string, unknown> };
      outputSchema: { properties: Record<string, unknown> };
    };
    assert.equal(translate.name, "skott_translate");
    assert.deepEqual(Object.keys(translate.inputSchema.properties).sort(), ["file", "from"]);
    assert.ok(
      "unsupported" in translate.outputSchema.properties,
      "unsupported[] frozen inside translate",
    );
    assert.equal(SKOTT_TOOL_NAMES.length, 9);
  } finally {
    await client.close();
    await server.close();
  }
});
