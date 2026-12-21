import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = join(fileURLToPath(new URL(".", import.meta.url)));
const DIST_ENTRY = join(HERE, "..", "dist", "index.js");
const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";

test("E03-S07 AC6: spawned `skott mcp` (dist) writes only protocol frames to stdout", async (t) => {
  if (!existsSync(DIST_ENTRY)) {
    t.skip("dist/index.js not built (run pnpm build first)");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "skott-mcp-spawn-"));
  const home = mkdtempSync(join(tmpdir(), "skott-mcp-home-"));
  writeFileSync(
    join(root, "skott.toml"),
    `[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n[language]\nedition = "0.1"\n`,
  );
  mkdirSync(join(root, ".skott"), { recursive: true });
  const child = spawn(process.execPath, [DIST_ENTRY, "mcp"], {
    cwd: root,
    env: { ...process.env, HOME: home },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (c: string) => {
    stdout += c;
  });
  child.stderr.on("data", (c: string) => {
    stderr += c;
  });
  const exited = new Promise<number>((resolve) => {
    child.once("exit", (code) => resolve(code ?? -1));
  });
  try {
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "cli-spawn-test", version: "1" },
        },
      })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
    );
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const lines = stdout.split("\n").filter((l) => l.trim() !== "");
      let ids: unknown[] = [];
      try {
        ids = lines.map((l) => (JSON.parse(l) as { id?: unknown }).id);
      } catch {
        ids = [];
      }
      if (ids.includes(1) && ids.includes(2)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    child.stdin.end();
    const code = await Promise.race([
      exited,
      new Promise<number>((resolve) => setTimeout(() => resolve(-99), 10_000)),
    ]);
    if (code === -99) child.kill("SIGKILL");
    assert.equal(code, 0, `exit (stderr: ${stderr.slice(0, 500)})`);
    assert.equal(stdout.charAt(0), "{", "first stdout byte");
    const frames = stdout
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map(
        (l) => JSON.parse(l) as { jsonrpc?: string; id?: number; result?: Record<string, unknown> },
      );
    for (const f of frames) assert.equal(f.jsonrpc, "2.0");
    const init = frames.find((f) => f.id === 1);
    assert.equal(init?.result?.skottVersion, "0.1.0");
    assert.equal(init?.result?.schemaVersion, 1);
    assert.equal(init?.result?.compilerRev, REV);
    const tools = (frames.find((f) => f.id === 2)?.result?.tools ?? []) as { name: string }[];
    assert.ok(tools.some((tool) => tool.name === "skott_check"));
    assert.ok(
      !tools.some((tool) => tool.name === "skott_translate"),
      "translate stays unlisted until E08",
    );
  } finally {
    child.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
