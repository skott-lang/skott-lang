/**
 * Test/gate starter (E03-S04): starts one detached job from argv and
 * exits immediately — the "kill the CLI" half of the AC1 verify.
 * Usage: node job-starter.ts <jobsRoot> <queueDir> <projectRoot> <argvJson>
 * Prints the jobId on stdout, then exits (parent death must not kill
 * the setsid job). Test-only; production callers use startJob().
 */
import { startJob } from "../../src/index.ts";

const [jobsRoot, queueDir, projectRoot, argvJson] = process.argv.slice(2);
if (
  jobsRoot === undefined ||
  queueDir === undefined ||
  projectRoot === undefined ||
  argvJson === undefined
) {
  console.error("[job-starter] usage: job-starter <jobsRoot> <queueDir> <projectRoot> <argvJson>");
  process.exit(2);
}
let argv: unknown;
try {
  argv = JSON.parse(argvJson) as unknown;
} catch (error) {
  console.error("[job-starter] argvJson is not JSON", error);
  process.exit(2);
}
if (!Array.isArray(argv) || !argv.every((a) => typeof a === "string") || argv.length === 0) {
  console.error("[job-starter] argvJson must be a non-empty string array");
  process.exit(2);
}
const started = startJob({
  spec: { command: "check", argv, projectRoot, actor: "cli" },
  jobsRoot,
  queueDir,
});
console.log(started.jobId);
