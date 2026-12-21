/**
 * AC6 spawn fixture: a real stdio server (createSkottMcpServer +
 * runSkottMcpStdio) with a test-double check runner that deliberately
 * writes to console.log — if the stderr redirect regresses, that line
 * lands on stdout between frames and the spawn test fails.
 */
import { runSkottMcpStdio } from "../../src/server.ts";

const info = {
  skottVersion: "0.1.0",
  schemaVersion: 1 as const,
  compilerRev: "3237c1496bb7566637d2bacf51c67d8c984d4e56",
  edition: "0.1",
};

const code = await runSkottMcpStdio({
  projectRoot: process.cwd(),
  info,
  check: async () => {
    console.log("STDOUT-POISON-SHOULD-GO-TO-STDERR");
    console.error("[double] failing check");
    return {
      diagnostics: [
        {
          schemaVersion: 1 as const,
          id: "RATTLE-PROOF-OBLIGATION-main.skott:1:1",
          severity: "error" as const,
          phase: "proof" as const,
          code: "RATTLE-PROOF-OBLIGATION",
          message: "goal not proved",
          file: "main.skott",
          span: { startLine: 1, startCol: 1, endLine: 1, endCol: 2 },
          origin: "skott" as const,
          raw: "error: goal not proved (double)",
          compiler: { repo: "https://github.com/anthropics/rattle", rev: info.compilerRev },
        },
      ],
      artifacts: [],
      accepted: false,
      exit: 1,
    };
  },
  build: async () => ({ diagnostics: [], artifacts: [], ok: true, exit: 0 }),
});
process.exitCode = code;
