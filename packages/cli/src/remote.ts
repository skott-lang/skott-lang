import { spawn } from "node:child_process";

/**
 * The cli ssh/rsync wrapper — the ONLY cli file allowed to touch the
 * process-spawn module (enforced by scripts/check-deps.ts). Fixed safe
 * ssh options, argv arrays only, never a shell. Remote execution itself
 * (jobs, sandbox re-validation on the remote) lands in E03; this wrapper
 * is the transport one-call-site it will use.
 */

const HOST_RE = /^[A-Za-z0-9._-]+(@[A-Za-z0-9._-]+)?$/;

function assertHost(host: string): void {
  if (!HOST_RE.test(host)) throw new TypeError(`remote wrapper: unsafe host "${host}"`);
}

function assertArgv(argv: readonly string[], what: string): void {
  if (argv.length === 0 || !argv.every((a) => typeof a === "string" && a.length > 0)) {
    throw new TypeError(`remote wrapper: ${what} argv must be non-empty strings`);
  }
}

/** Fixed-option ssh argv: BatchMode, timeouts, quiet, no TTY allocation. */
export function buildSshArgs(host: string, remoteArgv: readonly string[]): string[] {
  assertHost(host);
  assertArgv(remoteArgv, "ssh");
  return [
    "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=10",
    "-o", "LogLevel=ERROR",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=4",
    "-T",
    host,
    ...remoteArgv,
  ];
}

/** Project sync argv (skips job state); the two hosts never talk directly. */
export function buildRsyncArgs(localPaths: readonly string[], host: string, remoteDir: string): string[] {
  assertHost(host);
  assertArgv(localPaths, "rsync source");
  if (!remoteDir.startsWith("/")) throw new TypeError("remote wrapper: remoteDir must be an absolute path");
  return ["-a", "--delete", "--exclude", ".skott/jobs", "-e", "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR", ...localPaths, `${host}:${remoteDir}/`];
}

export interface RemoteRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function run(binary: string, args: readonly string[]): Promise<RemoteRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [...args], { shell: false });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (c: Buffer) => out.push(c));
    child.stderr?.on("data", (c: Buffer) => err.push(c));
    child.on("error", (error) => {
      console.error(`[cli.remote ${binary}] spawn failed`, error);
      reject(error);
    });
    child.on("close", (code) => {
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

/**
 * AC6 limits for a job-starting remote command: `nice -n 15 taskset
 * -c 0-23 <argv…>` by default on r38, configurable via `[remote].
 * cpuset` (null cpuset omits taskset; null nice omits nice).
 */
export function wrapRemoteLimits(
  remoteArgv: readonly string[],
  limits: { nice?: number | null; cpuset?: string | null } = {},
): string[] {
  assertArgv(remoteArgv, "ssh");
  const nice = limits.nice === undefined ? 15 : limits.nice;
  const cpuset = limits.cpuset === undefined ? "0-23" : limits.cpuset;
  if (cpuset !== null && !/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(cpuset)) {
    throw new TypeError(`remote wrapper: unsafe cpuset ${JSON.stringify(cpuset)}`);
  }
  if (nice !== null && (!Number.isInteger(nice) || nice < -20 || nice > 19)) {
    throw new TypeError(`remote wrapper: unsafe nice ${String(nice)}`);
  }
  const out: string[] = [];
  if (nice !== null) out.push("nice", "-n", String(nice));
  if (cpuset !== null) out.push("taskset", "-c", cpuset);
  out.push(...remoteArgv);
  return out;
}

export function buildSshArgsWithLimits(
  host: string,
  remoteArgv: readonly string[],
  limits: { nice?: number | null; cpuset?: string | null } = {},
): string[] {
  return buildSshArgs(host, wrapRemoteLimits(remoteArgv, limits));
}

export function runSsh(
  host: string,
  remoteArgv: readonly string[],
  limits: { nice?: number | null; cpuset?: string | null } = {},
): Promise<RemoteRunResult> {
  return run("ssh", buildSshArgsWithLimits(host, remoteArgv, limits));
}

export function runRsync(localPaths: readonly string[], host: string, remoteDir: string): Promise<RemoteRunResult> {
  return run("rsync", buildRsyncArgs(localPaths, host, remoteDir));
}
