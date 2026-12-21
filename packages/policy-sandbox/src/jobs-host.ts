/**
 * Detached job host entry (spawned by startJob via `setsid`):
 * `node jobs-host.js <jobDir> <queueDir>`. Re-reads spec.json from
 * disk, takes the flock queue, runs the inner command through
 * runSandboxed (jobs.ts), writes result.json then terminal job.json.
 * Kept in its own file so the compiled dist has a stable entry; the
 * TS source runs directly under Node type-stripping in tests.
 */
import { runJobHost, settleJobFailed } from "./jobs.ts";

const jobDir = process.argv[2];
const queueDir = process.argv[3];
if (jobDir === undefined || queueDir === undefined) {
  console.error("[jobs-host] usage: jobs-host <jobDir> <queueDir>");
  process.exit(3);
}

runJobHost(jobDir, queueDir).then(
  () => {
    process.exitCode = 0;
  },
  (error: unknown) => {
    console.error("[jobs-host] host failed before writing a result", error);
    // Fail closed: settle to failed/exit-3 when the job file is still
    // readable; if the host was SIGKILLed this never runs and the job
    // reads lost via its persisted pid.
    try {
      settleJobFailed(jobDir, "HOST_FAILED", "job host exited before writing a result");
    } catch (settleError) {
      console.error(
        "[jobs-host] settling failed job failed (job will read lost via persisted pid)",
        settleError,
      );
    }
    process.exitCode = 3;
  },
);
