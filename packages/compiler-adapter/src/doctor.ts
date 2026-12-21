import { existsSync, readFileSync, readdirSync, statSync, statfsSync } from "node:fs";
import { homedir, totalmem } from "node:os";
import { join } from "node:path";
import {
  captureReadonly,
  kernelAtLeastRunFloor,
  probeSandbox,
  RUN_KERNEL_FLOOR,
  unsandboxedAvailable,
  whichInPath,
  type HostRole,
  type SandboxProbe,
} from "@skott-lang/policy-sandbox";
export type { HostRole } from "@skott-lang/policy-sandbox";
export type { SandboxProbe } from "@skott-lang/policy-sandbox";

/**
 * `skott doctor` probes (E02-S07 AC2): read-only host preflight. Each
 * check reports ok/fail with a fix hint; any fail makes the overall
 * result exit 3. All probes are injectable seams for tests.
 */

export interface DoctorCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  hint?: string;
}

export interface DoctorResult {
  checks: DoctorCheck[];
  ok: boolean;
  exitCode: 0 | 3;
  /** Host role this verdict was computed for (E03-S11 AC5 follow-up). */
  hostRole: HostRole;
  /** AC5: the unsandboxed fallback branch exists only on build hosts when the sandbox probe failed; always false on run hosts (run is never unsandboxed). */
  unsandboxedAvailable: boolean;
}

export interface DoctorSeams {
  /** Host role: "build" (default) keeps every toolchain row gating; "run" reports build-only rows n/a and never offers unsandboxed mode. */
  hostRole?: HostRole;
  /** E03-S11 AC3/AC5: a `[remote].runHost` is configured for `skott run` routing (cli doctor probes ./skott.toml on the production path). Only words the informational build-host run-floor row; default false. */
  runHostConfigured?: boolean;
  totalMemBytes: () => number;
  detectAvx2: () => boolean;
  freeDiskBytes: (path: string) => number;
  which: (name: string) => string | null;
  diskPath: string;
  /** E03-S03 AC4 sandbox probe; default runs the real host probe. */
  sandboxProbe?: () => SandboxProbe;
  /** E03-S11 AC5: compiler cache dir size in bytes; default walks ~/.cache/skott/compilers. */
  cacheSizeBytes?: (dir: string) => number;
  /** E03-S11 AC5: compiler cache dir; default ~/.cache/skott/compilers. */
  cacheDir?: string;
}

/** Best-effort recursive size (capped traversal); unreadable entries log and count 0. */
export function dirSizeBytes(dir: string, maxEntries = 20_000): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length > 0 && seen < maxEntries) {
    const cur = stack.pop() ?? "";
    let names: string[];
    try {
      names = readdirSync(cur);
    } catch (error) {
      console.error(`[compiler-adapter.doctor] cache scan ${cur} failed`, error);
      continue;
    }
    for (const name of names) {
      if (seen++ >= maxEntries) break;
      const p = join(cur, name);
      try {
        const st = statSync(p);
        if (st.isDirectory()) stack.push(p);
        else total += st.size;
      } catch (error) {
        console.error(`[compiler-adapter.doctor] cache stat ${p} failed`, error);
      }
    }
  }
  return total;
}

const GIB = 1024 ** 3;

export function defaultDoctorSeams(
  pathEnv: string = process.env.PATH ?? "",
  extraDirs: readonly string[] = [],
  hostRole: HostRole = "build",
): DoctorSeams {
  const dirs = [join(homedir(), ".cargo", "bin"), ...extraDirs];
  return {
    hostRole,
    totalMemBytes: () => totalmem(),
    detectAvx2: detectAvx2Default,
    freeDiskBytes: (path) => {
      const st = statfsSync(path);
      return st.bavail * st.bsize;
    },
    which: (name) => whichInPath(name, pathEnv, dirs),
    diskPath: homedir(),
    sandboxProbe: () => probeSandbox({ role: hostRole }),
  };
}

function detectAvx2Default(): boolean {
  // AVX2 is an x86-64 feature; arm64 hosts (incl. Apple Silicon) cannot have it.
  if (process.arch !== "x64") return false;
  if (process.platform === "linux") {
    try {
      return /(^|\s)avx2(\s|$)/.test(readFileSync("/proc/cpuinfo", "utf8"));
    } catch (error) {
      console.error("[compiler-adapter.doctor] reading /proc/cpuinfo failed", error);
      return false;
    }
  }
  if (process.platform === "darwin") {
    const res = captureReadonly(["sysctl", "-n", "machdep.cpu.features"]);
    return res.exitCode === 0 && /(^|\s)AVX2(\s|$)/.test(res.stdout.trim());
  }
  return false;
}

export async function runDoctor(seams: DoctorSeams = defaultDoctorSeams()): Promise<DoctorResult> {
  const checks: DoctorCheck[] = [];
  const push = (c: DoctorCheck) => checks.push(c);
  // Role-aware verdict (E03-S11 AC5 follow-up): a run host has no
  // compiler by design, so build-only rows (bazelisk, rustup,
  // Bazel-in-bwrap) report n/a there instead of failing doctor;
  // run-tier/userns/bwrap rows gate on both roles, the run-floor
  // row gates only on run hosts (informational on build hosts).
  const role: HostRole = seams.hostRole ?? "build";
  const isRun = role === "run";
  push({
    id: "host-role",
    label: "host role",
    ok: true,
    detail: isRun ? "run host (no compiler by design; build rows n/a)" : "build host",
  });

  const ramGiB = seams.totalMemBytes() / GIB;
  push({
    id: "ram",
    label: "RAM",
    ok: ramGiB >= 32,
    detail: `${ramGiB.toFixed(1)} GiB (need >= 32 GiB)`,
    hint: "free RAM or use a build host with at least 32 GiB (e.g. r38)",
  });

  const avx2 = seams.detectAvx2();
  push({
    id: "avx2",
    label: "AVX2",
    ok: avx2,
    detail: avx2 ? "AVX2 present" : "AVX2 not present",
    hint: "the compiler needs an x86-64 CPU with AVX2; use r38 or another AVX2 host",
  });

  let freeGiB = -1;
  try {
    freeGiB = seams.freeDiskBytes(seams.diskPath) / GIB;
  } catch (error) {
    console.error("[compiler-adapter.doctor] free-disk probe failed", error);
  }
  push({
    id: "disk",
    label: "free disk",
    ok: freeGiB >= 32,
    detail:
      freeGiB >= 0
        ? `${freeGiB.toFixed(1)} GiB free at ${seams.diskPath} (need >= 32 GiB)`
        : "free disk unknown",
    hint: "free at least 32 GiB for the compiler cache and Bazel outputs",
  });

  const bash = seams.which("bash");
  const coreutils = ["ls", "uname", "head"].map((n) => seams.which(n));
  const missingCore = ["ls", "uname", "head"].filter((_, i) => coreutils[i] === null);
  push({
    id: "bash-coreutils",
    label: "bash/coreutils",
    ok: bash !== null && missingCore.length === 0,
    detail:
      bash !== null && missingCore.length === 0
        ? `bash at ${bash}; coreutils present`
        : `bash ${bash ?? "missing"}; missing coreutils: ${missingCore.join(", ") || "none"}`,
    hint: "install bash and coreutils (macOS: `brew install coreutils`)",
  });

  const bazelisk = seams.which("bazelisk") ?? seams.which("bazel");
  push({
    id: "bazelisk",
    label: "bazelisk",
    ok: isRun || bazelisk !== null,
    detail: isRun ? "n/a (run host)" : bazelisk !== null ? bazelisk : "bazelisk/bazel not on PATH",
    hint: "install bazelisk (https://github.com/bazelbuild/bazelisk/releases)",
  });

  const rustup = seams.which("rustup");
  push({
    id: "rustup",
    label: "rustup",
    ok: isRun || rustup !== null,
    detail: isRun ? "n/a (run host)" : rustup !== null ? rustup : "rustup not on PATH",
    hint: "install rustup (https://rustup.rs) — the compiler bootstrap needs it",
  });

  const systemdRun = seams.which("systemd-run");
  push({
    id: "systemd-run",
    label: "systemd-run",
    ok: systemdRun !== null,
    detail:
      systemdRun !== null
        ? systemdRun
        : "systemd-run not present (resource limits fall back to timeout/ulimit)",
    hint: "install systemd (provides systemd-run) on systemd hosts — doctor requires it, so its absence fails this preflight (exit 3) even though limits fall back to timeout/ulimit",
  });

  // E03-S05 AC8: remote doctor lists the transport/queue tools by name.
  for (const tool of ["rsync", "flock", "setsid"] as const) {
    const found = seams.which(tool);
    push({
      id: `tool-${tool}`,
      label: tool,
      ok: found !== null,
      detail: found !== null ? found : `${tool} not on PATH`,
      hint: `install ${tool} on the remote host (rsync/flock/setsid) — remote mode and the job queue need it`,
    });
  }

  const prlimit = seams.which("prlimit");
  push({
    id: "prlimit",
    label: "prlimit",
    ok: prlimit !== null,
    detail: prlimit !== null ? prlimit : "prlimit not present",
    hint: "install util-linux (provides prlimit) for per-run resource limits",
  });

  // E03-S03 AC4: sandbox probes — userns, AppArmor setting, bwrap
  // version (+ required flags), kernel, Bazel-in-bwrap smoke. Any
  // failure fails doctor (exit 3) and makes check/build refuse.
  const probe = (seams.sandboxProbe ?? (() => probeSandbox({ role })))();
  push({
    id: "sandbox-userns",
    label: "sandbox userns",
    ok: probe.userns,
    detail: probe.userns
      ? "unprivileged user namespaces work"
      : "unprivileged user namespaces unavailable",
    hint: "use a host where `unshare --user --map-current-user true` works (do not loosen sysctls to force it)",
  });
  push({
    id: "sandbox-apparmor",
    label: "sandbox AppArmor",
    ok: probe.apparmor !== "1",
    detail: `apparmor_restrict_unprivileged_userns = ${probe.apparmor}`,
    hint: "AppArmor restricts unprivileged userns on this host; check the bubblewrap AppArmor profile",
  });
  const flagNames: readonly (keyof SandboxProbe["features"])[] = [
    "unshareNet",
    "unsharePid",
    "unshareIpc",
    "dieWithParent",
    "newSession",
    "clearenv",
    "capDrop",
  ];
  const missingFlags = flagNames.filter((k) => !probe.features[k]);
  push({
    id: "sandbox-bwrap",
    label: "sandbox bwrap",
    ok: probe.bwrapPath !== null && probe.bwrapVersion !== null && missingFlags.length === 0,
    detail:
      probe.bwrapPath !== null
        ? `${probe.bwrapVersion ?? "unknown version"} at ${probe.bwrapPath}; missing flags: ${missingFlags.join(", ") || "none"}`
        : "bwrap not found",
    hint: "install bubblewrap (bwrap) with --unshare-net/--unshare-pid/--clearenv/--cap-drop support",
  });
  push({
    id: "sandbox-kernel",
    label: "sandbox kernel",
    ok: probe.platform === "linux",
    detail: `${probe.platform} kernel ${probe.kernel}`,
    hint: "sandboxed check/build needs a Linux host (r38/r141); macOS dispatches remotely",
  });
  push({
    id: "sandbox-bazel-smoke",
    label: "sandbox Bazel-in-bwrap",
    ok: isRun || probe.bazelInBwrap,
    detail: isRun
      ? "n/a (run host)"
      : probe.bazelInBwrap
        ? "bazel runs inside bwrap --unshare-net"
        : "bazel-in-bwrap smoke failed or bazel missing",
    hint: "install bazel and verify `bwrap --unshare-net … bazel --version` exits 0 (build hosts only)",
  });
  // E03-S11 AC5: run-tier sandbox (userns+bwrap+run argv, no Bazel)
  // and the 6.18 run floor, listed on every host.
  const runOk = probe.okRun ?? probe.ok;
  push({
    id: "sandbox-run-tier",
    label: "sandbox run-tier (no Bazel needed)",
    ok: runOk,
    detail: runOk
      ? "userns+bwrap run-tier argv works (run host ready)"
      : "run-tier sandbox smoke failed (userns/bwrap)",
    hint: "a run host needs working unprivileged userns and bwrap with the run-tier flags; Bazel is NOT required there",
  });
  const floorOk = probe.platform === "linux" && kernelAtLeastRunFloor(probe.kernel);
  // E03-S11 AC2 (E02-S07): the run floor gates only on a run-role
  // host (it executes programmes there). On a build host it is
  // informational: r38 (5.15) builds but never runs — `skott run`
  // routes to the run host (E03-S11 AC3) — so the row shows the
  // kernel and the routing fact without failing doctor.
  const runHostConfigured = seams.runHostConfigured ?? false;
  push({
    id: "run-floor",
    label: `run floor (kernel >= ${RUN_KERNEL_FLOOR})`,
    ok: isRun ? floorOk : true,
    detail:
      probe.platform !== "linux"
        ? `run floor ${RUN_KERNEL_FLOOR}: n/a on ${probe.platform} (run routes to a Linux run host)`
        : floorOk
          ? `kernel ${probe.kernel} meets the ${RUN_KERNEL_FLOOR} run floor`
          : isRun
            ? `kernel ${probe.kernel} is below the ${RUN_KERNEL_FLOOR} run floor — executed programmes need a kernel >= ${RUN_KERNEL_FLOOR} on this run host (exit 3)`
            : `kernel ${probe.kernel} is below the ${RUN_KERNEL_FLOOR} run floor (build host: informational) — run routes to the run host${runHostConfigured ? " ([remote].runHost configured)" : "; no run host configured"}`,
    hint:
      probe.platform !== "linux" || floorOk
        ? `executed programmes need kernel >= ${RUN_KERNEL_FLOOR} (R02); route run to a host at or above the floor ([remote].runHost)`
        : isRun
          ? `executed programmes need kernel >= ${RUN_KERNEL_FLOOR} (R02) on the run host`
          : runHostConfigured
            ? `executed programmes need kernel >= ${RUN_KERNEL_FLOOR} (R02); skott run routes to the configured run host ([remote].runHost) — this build host never executes them`
            : `no run host configured — executed programmes need kernel >= ${RUN_KERNEL_FLOOR} (R02); set [remote].runHost in skott.toml (e.g. "skott@192.168.1.141") or pass --run-host`,
  });
  // E03-S11 AC5: compiler cache size.
  const cacheDir = seams.cacheDir ?? join(homedir(), ".cache", "skott", "compilers");
  const cacheBytes = (seams.cacheSizeBytes ?? dirSizeBytes)(cacheDir);
  const mib = cacheBytes / 1024 ** 2;
  push({
    id: "compiler-cache",
    label: "compiler cache size",
    ok: Number.isFinite(cacheBytes) && cacheBytes >= 0,
    detail: `${mib >= 1024 ? `${(mib / 1024).toFixed(2)} GiB` : `${mib.toFixed(1)} MiB`} at ${cacheDir}`,
    hint: "the per-rev compiler cache lives here; a cold cache means a 4-6 h first build (skott setup)",
  });

  const ok = checks.every((c) => c.ok);
  // Run hosts never offer unsandboxed mode (no compiler there, and
  // `skott run` is never unsandboxed) — even when the build-role
  // probe verdict is false, which is the normal run-host state.
  return {
    checks,
    ok,
    exitCode: ok ? 0 : 3,
    hostRole: role,
    unsandboxedAvailable: isRun ? false : unsandboxedAvailable(probe),
  };
}
