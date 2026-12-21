import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LlmUsageSchema,
  type LlmCompletionRequest,
  type LlmCompletionResult,
  type LlmProvider,
} from "../src/index.ts";

/** AC1a: a stub provider implementing the single protocol LlmProvider interface typechecks and runs. */
class StubProvider implements LlmProvider {
  readonly provider = "stub-cloud";
  readonly modelSnapshotId = "stub-snapshot-2026-01-01";
  readonly temperature = 0;
  calls = 0;
  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    this.calls++;
    assert.ok(request.messages.length > 0);
    return {
      text: "ok",
      toolCalls: [{ id: "call-1", name: "lookup", arguments: { q: "x" } }],
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 2,
        cacheWriteTokens: 1,
        reasoningTokens: 3,
      },
      modelSnapshotId: this.modelSnapshotId,
      temperature: this.temperature,
    };
  }
}

test("AC1a: LlmProvider stub implements tool calling, usage buckets, snapshot id, temperature", async () => {
  const provider: LlmProvider = new StubProvider();
  const result = await provider.complete({
    messages: [{ role: "user", content: "hi" }],
    tools: [{ name: "lookup", parameters: { type: "object" } }],
    temperature: 0,
  });
  assert.equal(provider.provider, "stub-cloud");
  assert.equal(result.modelSnapshotId, "stub-snapshot-2026-01-01");
  assert.equal(result.temperature, 0);
  assert.equal(result.toolCalls[0]?.name, "lookup");
  assert.deepEqual(result.usage, {
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 2,
    cacheWriteTokens: 1,
    reasoningTokens: 3,
  });
  assert.equal(LlmUsageSchema.safeParse(result.usage).success, true);
  assert.equal(
    LlmUsageSchema.safeParse({ ...result.usage, reasoningTokens: -1 }).success,
    false,
    "negative usage bucket rejected",
  );
  assert.equal(
    LlmUsageSchema.safeParse({ ...result.usage, extra: 1 }).success,
    false,
    "unknown usage keys rejected (strict object)",
  );
});
