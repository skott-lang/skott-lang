import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  authorize,
  defaultGateSeams,
  HOME_SENTINEL,
  kernelAtLeastRunFloor,
  parseKernelMajorMinor,
  probeSandbox,
  resetSandboxProbeCacheForTests,
  resetUnsafeConfirmationForTests,
  RUN_KERNEL_FLOOR,
  SandboxRefusal,
  type GateSeams,
  type HostRole,
} from "../src/index.ts";

function seams(over: Partial<GateSeams> = {}): { seams: GateSeams; root: string } {
  resetUnsafeConfirmationForTests();
  const root = mkdtempSync(join(tmpdir(), "skott-role-"));
  return {
    root,
    seams: {
      ...defaultGateSeams(),
      stdinIsTTY: true,
      stdoutIsTTY: true,
      openDevTty: () => true,
      promptYes: () => "yes\n",
      getEuid: () => 1001,
      hostname: () => "testhost",
      sandboxAvailable: (role?: HostRole) => role === "run",
      now: () => new Date().toISOString(),
      writeStderr: () => {},
      ...over,
    },
  };
}

test("probe split: run role does not require Bazel; build role still does (E03-S11)", () => {
  const { seams: s } = seams();
  // Only the run role is "available" under this fake (userns+bwrap ok,
  // Bazel absent — the r141 shape).
  const runSpec = {
    command: "run",
    argv: ["/data/skott-run/S1/main"],
    projectRoot: mkdtempSync(join(tmpdir(), "skott-role-run-")),
    actor: "cli" as const,
    hostRole: "run" as const,
  };
  const record = authorize(runSpec, s);
  assert.equal(record.decision, "allow");
  // The same host under the build role (default) refuses exit 3.
  assert.throws(
    () =>
      authorize(
        { command: "check", argv: ["/bin/true"], projectRoot: runSpec.projectRoot, actor: "cli" },
        s,
      ),
    (e: unknown) => e instanceof SandboxRefusal && e.exitCode === 3,
  );
});

test("probe split: a run spec is still refused when userns/bwrap fail (all roles unavailable)", () => {
  const { seams: s, root } = seams({ sandboxAvailable: () => false });
  assert.throws(
    () =>
      authorize(
        { command: "run", argv: ["/x/main"], projectRoot: root, actor: "cli", hostRole: "run" },
        s,
      ),
    (e: unknown) => e instanceof SandboxRefusal && e.exitCode === 3,
  );
});

test("probe: role-adjusted ok fields exist and denyUserns fails BOTH roles closed", () => {
  const denied = probeSandbox({ denyUserns: true, force: true });
  try {
    assert.equal(denied.okBuild, false);
    assert.equal(denied.okRun, false);
    assert.equal(probeSandbox({ denyUserns: true, force: true, role: "run" }).ok, false);
    assert.equal(probeSandbox({ denyUserns: true, force: true, role: "build" }).ok, false);
  } finally {
    resetSandboxProbeCacheForTests();
  }
  const real = probeSandbox({ force: true });
  try {
    assert.equal(typeof real.okRun, "boolean");
    assert.equal(typeof real.runSmoke, "boolean");
    // Legacy `ok` stays the BUILD-role verdict (doctor/back-compat).
    assert.equal(real.ok, real.okBuild);
  } finally {
    resetSandboxProbeCacheForTests();
  }
});

test("HOME_SENTINEL: one shared constant value (producer/matcher/probe cannot drift)", () => {
  assert.equal(HOME_SENTINEL, "/nonexistent-home");
});

test("run floor: 6.18 constant and fail-closed parsing", () => {
  assert.equal(RUN_KERNEL_FLOOR, "6.18");
  assert.deepEqual(parseKernelMajorMinor("7.0.0-29-generic"), { major: 7, minor: 0 });
  assert.deepEqual(parseKernelMajorMinor("6.18.4"), { major: 6, minor: 18 });
  assert.equal(parseKernelMajorMinor("darwin25"), null);
  assert.ok(kernelAtLeastRunFloor("6.18"));
  assert.ok(!kernelAtLeastRunFloor("6.18".replace("6.18", "6.9")));
});
