// node-wrapper.test.mjs -- E07-S04 AC1-AC5 (node --test).
//
// On a linux-x64 host with the .so present (r141) every group
// runs. Anywhere else (the Mac gate host has no .so and koffi's
// linux addon is absent) native groups skip WITH a reason; the
// platform/ABI unit tests always run. Probe group needs
// SKOTT_PROBE_SO pointing at the E07-S01 probe .so.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, "..");
const BUNDLED_SO = join(PKG, "native", "libskott_json.so");
const OVERRIDE_SO = process.env["SKOTT_JSON_SO"];
const soPresent =
  (OVERRIDE_SO !== undefined && OVERRIDE_SO !== "" && existsSync(OVERRIDE_SO)) ||
  existsSync(BUNDLED_SO);
const onLinuxX64 = process.platform === "linux" && process.arch === "x64";
const native = onLinuxX64 && soPresent;
const nativeSkip = native
  ? false
  : `needs linux-x64 + libskott_json.so (platform=${process.platform}-${process.arch}, so_present=${soPresent}); real run is on r141`;

const { assertSupportedPlatform, checkAbiVersion, JsonAbiVersionError, resolveLibraryPath } =
  await import("../dist/index.js");

// ---- SKOTT_JSON_SO set-but-empty fails closed ----------------------
test("override: SKOTT_JSON_SO set-but-empty throws instead of falling through", () => {
  assert.throws(() => resolveLibraryPath(""), /SKOTT_JSON_SO is set but empty/);
  assert.throws(
    () => resolveLibraryPath(join(PKG, "no-such-libskott_json.so")),
    /refusing to fall back/,
  );
});

// ---- AC5: non-Linux host throws naming the platform ---------------
test("platform: non-linux host throws 'linux-x64 (glibc) only'", () => {
  assert.throws(() => assertSupportedPlatform("darwin", "arm64"), /linux-x64 \(glibc\) only/);
  assert.throws(() => assertSupportedPlatform("win32", "x64"), /linux-x64 \(glibc\) only/);
  assert.throws(() => assertSupportedPlatform("linux", "arm64"), /linux-x64 \(glibc\) only/);
  assertSupportedPlatform("linux", "x64"); // must not throw
});

test("platform: simulated process.platform is rejected at load", async () => {
  const { loadNative } = await import("../dist/index.js");
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  let simulated = false;
  if (descriptor?.configurable) {
    Object.defineProperty(process, "platform", { value: "darwin" });
    try {
      assert.throws(() => loadNative(), /linux-x64 \(glibc\) only/);
      simulated = true;
    } finally {
      Object.defineProperty(process, "platform", { value: descriptor.value });
    }
  }
  if (!simulated) {
    // process.platform not writable here: simulate via the explicit
    // options the loader defaults from process.platform/arch.
    assert.throws(
      () => loadNative({ platform: "darwin", arch: "arm64" }),
      /linux-x64 \(glibc\) only/,
    );
  }
});

// ---- AC3 (unit half): version mismatch rejected clearly ----------
test("abi: checkAbiVersion(999) throws JsonAbiVersionError naming both versions", () => {
  assert.throws(
    () => checkAbiVersion(999),
    (error) =>
      error instanceof JsonAbiVersionError &&
      error.actual === 999 &&
      error.expected === 1 &&
      error.message.includes("ABI version mismatch") &&
      error.message.includes("999"),
  );
  checkAbiVersion(1); // must not throw
  assert.throws(() => checkAbiVersion(-1), TypeError);
  assert.throws(() => checkAbiVersion(1.5), TypeError);
});

// ---- AC3: struct + slice against the real API ---------------------
test(
  "struct+slice: error record, spans and accessors match the C test values",
  { skip: nativeSkip },
  async () => {
    const { ERROR_CODES, JsonParseError, parse, validate, liveHandleCount } =
      await import("../dist/index.js");
    const utf8 = (s) => new TextEncoder().encode(s);

    assert.equal(validate(utf8('[1, 2.5, "x"]')), null);
    assert.deepEqual(validate(utf8("[1,")), { code: ERROR_CODES.UnexpectedEnd, offset: 3n });
    assert.deepEqual(validate(new Uint8Array(0)), { code: ERROR_CODES.UnexpectedEnd, offset: 0n });

    const num = parse(utf8("-0.5e-2"));
    try {
      assert.equal(num.valueKind, 2);
      assert.deepEqual(num.tryNumberSpan(), { start: 0n, length: 7n });
      assert.ok(num.numberF64 < -0.0049 && num.numberF64 > -0.0051);
      assert.equal(num.tryStringSpan(), undefined);
      assert.equal(num.arrayLength, 0n);
    } finally {
      num.dispose();
    }

    const arr = parse(utf8("[10,20,30]"));
    try {
      assert.equal(arr.arrayLength, 3n);
      assert.deepEqual(arr.tryArrayItem(1), { start: 4n, length: 2n });
      assert.equal(arr.tryArrayItem(3), undefined);
      assert.equal(new TextDecoder().decode(arr.bytesOf({ start: 4n, length: 2n })), "20");
      assert.throws(() => arr.bytesOf({ start: 9n, length: 5n }), RangeError);
      assert.throws(() => arr.tryArrayItem(-1), RangeError);
    } finally {
      arr.dispose();
    }

    const obj = parse(utf8('{"a":1,"b":[2]}'));
    try {
      assert.deepEqual(obj.tryObjectGet("b"), { start: 11n, length: 3n });
      assert.equal(obj.tryObjectGet("zz"), undefined);
    } finally {
      obj.dispose();
    }

    assert.throws(
      () => parse(utf8("[1,")),
      (e) => e instanceof JsonParseError && e.code === 1 && e.offset === 3n,
    );
    assert.equal(liveHandleCount(), 0);
  },
);

test(
  "boundaries: non-Uint8Array input is rejected, use-after-dispose throws",
  { skip: nativeSkip },
  async () => {
    const { parse, validate } = await import("../dist/index.js");
    assert.throws(() => validate("[1]"), TypeError);
    assert.throws(() => validate(null), TypeError);
    assert.throws(() => parse(42), TypeError);
    const doc = parse(new TextEncoder().encode("1"));
    doc.dispose();
    doc.dispose(); // no-op
    assert.equal(doc.disposed, true);
    assert.throws(() => doc.valueKind, /used after dispose/);
    assert.throws(() => doc.tryStringSpan(), /used after dispose/);
  },
);

// ---- AC3: callback against the probe .so only ---------------------
const probeSo = process.env["SKOTT_PROBE_SO"];
const probeSkip =
  probeSo !== undefined && probeSo !== "" && existsSync(probeSo) && onLinuxX64
    ? false
    : `needs SKOTT_PROBE_SO (E07-S01 probe .so) on linux-x64; real run is on r141`;
test("callback: probe_apply with a JS callback (probe .so only)", { skip: probeSkip }, () => {
  const result = spawnSync(process.execPath, [join(HERE, "harness.mjs"), "--probe", probeSo], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /CASE probe_callback add_40_2=42 apply_cb_5=57/);
  assert.match(result.stdout, /PROBE_OK/);
});

// ---- AC1: 20 real documents ---------------------------------------
const REAL_DIR = join(PKG, "..", "json", "test-data", "real");
test("real: provenance has 20 lines and every file is 1 KiB-1 MiB", () => {
  const lines = readFileSync(join(REAL_DIR, "provenance.txt"), "utf8").trim().split("\n");
  assert.equal(lines.length, 20);
  const files = readdirSync(REAL_DIR).filter((f) => f.endsWith(".json"));
  assert.equal(files.length, 20);
  for (const file of files) {
    const size = statSync(join(REAL_DIR, file)).size;
    assert.ok(size >= 1024 && size <= 1024 * 1024, `${file} is ${size} bytes`);
    assert.ok(
      lines.some((l) => l.startsWith(`${file}\t`)),
      `${file} has a provenance line`,
    );
  }
});

test(
  "real: validate/parse agree with JSON.parse on all 20 (incl. the invalid one)",
  { skip: nativeSkip },
  async () => {
    const { parse, validate, liveHandleCount } = await import("../dist/index.js");
    const kindOf = (v) =>
      v === null
        ? 0
        : Array.isArray(v)
          ? 4
          : typeof v === "boolean"
            ? 1
            : typeof v === "number"
              ? 2
              : typeof v === "string"
                ? 3
                : 5;
    const files = readdirSync(REAL_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    const rootsSeen = new Set();
    let valid = 0;
    let invalid = 0;
    for (const file of files) {
      const bytes = new Uint8Array(readFileSync(join(REAL_DIR, file)));
      const error = validate(bytes);
      let nativeValue;
      let nativeOk = true;
      try {
        nativeValue = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        nativeOk = false;
      }
      assert.equal(error === null, nativeOk, `${file} verdict agreement`);
      if (nativeOk) {
        valid++;
        const doc = parse(bytes);
        try {
          assert.equal(doc.valueKind, kindOf(nativeValue), `${file} root kind`);
          rootsSeen.add(doc.valueKind);
        } finally {
          doc.dispose();
        }
      } else {
        invalid++;
        assert.throws(() => parse(bytes), `${file} parse throws`);
      }
    }
    assert.equal(invalid, 1, "exactly one invalid real document");
    assert.equal(valid, 19);
    assert.deepEqual(
      [...rootsSeen].sort(),
      [1, 2, 3, 4, 5, 0].sort(),
      "every root kind present (bool,number,string,array,object,null)",
    );
    assert.equal(liveHandleCount(), 0);
  },
);

// ---- AC4/AC6 packing hygiene visible without the .so --------------
test("package: koffi is exact-pinned in package.json", () => {
  const pkg = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"));
  assert.equal(pkg.dependencies.koffi, "2.16.4");
  assert.ok(!pkg.dependencies.koffi.startsWith("^") && !pkg.dependencies.koffi.startsWith("~"));
  // No os/cpu fields: npm would refuse install on other hosts
  // outright; the runtime linux-x64 (glibc) only throw is the gate.
});
