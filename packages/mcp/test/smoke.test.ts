import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
const server = new McpServer({ name: "smoke", version: "0.1.0" });
server.registerTool("dummy", { inputSchema: z.object({ n: z.number() }) }, async ({ n }) => ({
  content: [{ type: "text" as const, text: String(n) }],
}));
const client = new Client({ name: "smoke", version: "0.1.0" });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(a), client.connect(b)]);
const listed = await client.listTools();
assert.equal(listed.tools[0]?.name, "dummy");
const called = await client.callTool({ name: "dummy", arguments: { n: 42 } });
assert.match(JSON.stringify(called), /42/);
await client.close();
await server.close();
