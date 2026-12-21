// harness.mjs -- E07-S04 console test for the @skott-lang/json wrapper.
//
// Modes:
//   (default)    struct + slice + version-mismatch cases against the
//                shipped library; prints the same CASE lines as the
//                C ABI test (rt-libs/json/test/c_abi_test.c) for the
//                same inputs, plus CASE lines for the struct layout
//                and the version-mismatch rejection. Ends NODE_TESTS_OK.
//   --stress     AC2: 1,000,000 calls; prints RSS at call 100,000 and
//                at call 1,000,000 and the live-handle count.
//                Ends STRESS_OK.
//   --load-only  Load-level ABI assertion only: touch the native
//                library and print LOAD_OK. Used by
//                test/load-level.test.sh with a stub .so whose
//                skott_json_abi_version() returns 999: the process
//                must fail at load, before any parse. Removing the
//                wrapper's load-time check turns that test red.
//   --probe <libskott_probe.so>
//                AC3: callback marshalling against the E07-S01 probe
//                .so (never the shipped library, whose API takes no
//                callback). Ends PROBE_OK.
//   --real <dir> AC1: validate/parse every committed real document
//                in <dir>; prints one measured CASE line per file.
//                Ends REAL_OK.
//
// Exit 0 iff every check in the selected mode passes. Every count
// printed is measured in-process; nothing here prints a literal
// success the run did not observe.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import koffi from "koffi";
import {
  ERROR_CODES,
  JsonAbiVersionError,
  JsonParseError,
  SUPPORTED_ABI_VERSION,
  VALUE_KINDS,
  checkAbiVersion,
  ensureLoaded,
  freedHandleCount,
  liveHandleCount,
  loadNative,
  parse,
  validate,
} from "../dist/index.js";

let failures = 0;
function expect(cond, what) {
  if (!cond) {
    console.log(`FAIL ${what}`);
    failures++;
  }
}
const utf8 = (s) => new TextEncoder().encode(s);
function done(okLine) {
  if (failures > 0) {
    console.log(`FAILURES failures=${failures}`);
    return false;
  }
  console.log(okLine);
  return true;
}

// ---- AC2/AC3 cases against the shipped library --------------------
function runCases() {
  // Struct case: frozen {code: u32, offset: u64} layout.
  const errType = koffi.struct("HarnessSkottJsonError", { code: "uint32", offset: "uint64" });
  const structSize = koffi.sizeof(errType);
  const offsetAt = koffi.offsetof(errType, "offset");
  console.log(`CASE struct_error size=${structSize} offset_at=${offsetAt}`);
  expect(structSize === 16, "error struct size==16");
  expect(offsetAt === 8, "error offset field at 8");

  ensureLoaded();
  console.log(`CASE abi_version=${SUPPORTED_ABI_VERSION}`);
  expect(SUPPORTED_ABI_VERSION === 1, "abi_version==1");

  // Slice case 1: valid input.
  const good = validate(utf8('[1, 2.5, "x"]'));
  console.log(`CASE validate_good rc=${good === null ? 0 : good.code}`);
  expect(good === null, "validate good");

  // Slice case 2: first-error record arrives by struct.
  const badErr = validate(utf8("[1,"));
  console.log(
    `CASE validate_bad rc=${badErr?.code ?? 0} code=${badErr?.code ?? 0} offset=${badErr?.offset ?? 0}`,
  );
  expect(
    badErr !== null && badErr.code === ERROR_CODES.UnexpectedEnd && badErr.offset === 3n,
    "validate bad -> unexpected-end@3",
  );

  // Slice edge: empty span (pointer+length with length 0).
  const emptyErr = validate(new Uint8Array(0));
  console.log(
    `CASE validate_empty rc=${emptyErr?.code ?? 0} code=${emptyErr?.code ?? 0} offset=${emptyErr?.offset ?? 0}`,
  );
  expect(
    emptyErr !== null && emptyErr.code === ERROR_CODES.UnexpectedEnd && emptyErr.offset === 0n,
    "validate empty",
  );

  // Parse + accessors, same inputs/outputs as the C test.
  {
    const doc = parse(utf8("-0.5e-2"));
    try {
      const span = doc.tryNumberSpan();
      const v = doc.numberF64;
      console.log(
        `CASE parse_number kind=${doc.valueKind} span=${span?.start}:${span?.length} f64=${v.toPrecision(17)}`,
      );
      expect(doc.valueKind === VALUE_KINDS.Number, "value_type number==2");
      expect(span !== undefined && span.start === 0n && span.length === 7n, "number_span");
      expect(v < -0.0049 && v > -0.0051, "number_f64 ~ -0.005");
      expect(doc.tryStringSpan() === undefined, "string_span on number==undefined");
      expect(doc.arrayLength === 0n, "array_len on number==0");
    } finally {
      doc.dispose();
    }
  }
  {
    const doc = parse(utf8('"hi"'));
    try {
      const span = doc.tryStringSpan();
      console.log(`CASE parse_string kind=${doc.valueKind} span=${span?.start}:${span?.length}`);
      expect(doc.valueKind === VALUE_KINDS.String, "value_type string==3");
      expect(span !== undefined && span.start === 1n && span.length === 2n, "string_span hi");
    } finally {
      doc.dispose();
    }
  }
  {
    const doc = parse(utf8("[10,20,30]"));
    try {
      const span1 = doc.tryArrayItem(1);
      const oob = doc.tryArrayItem(3);
      console.log(
        `CASE parse_array kind=${doc.valueKind} len=${doc.arrayLength} item1=${span1 ? 1 : 0} span=${span1?.start}:${span1?.length} item_oob=${oob ? 1 : 0}`,
      );
      expect(doc.valueKind === VALUE_KINDS.Array, "value_type array==4");
      expect(doc.arrayLength === 3n, "array_len==3");
      expect(
        span1 !== undefined && span1.start === 4n && span1.length === 2n,
        "array_item 1 span 4:2",
      );
      expect(oob === undefined, "array_item oob==undefined");
    } finally {
      doc.dispose();
    }
  }
  {
    const doc = parse(utf8('{"a":1,"b":[2]}'));
    try {
      const spanB = doc.tryObjectGet("b");
      const missing = doc.tryObjectGet("zz");
      console.log(
        `CASE parse_object kind=${doc.valueKind} get_b=${spanB ? 1 : 0} span=${spanB?.start}:${spanB?.length} get_missing=${missing ? 1 : 0}`,
      );
      expect(doc.valueKind === VALUE_KINDS.Object, "value_type object==5");
      expect(
        spanB !== undefined && spanB.start === 11n && spanB.length === 3n,
        "object_get b span 11:3",
      );
      expect(missing === undefined, "object_get missing==undefined");
    } finally {
      doc.dispose();
    }
  }

  // Parse failure carries the same record as validate.
  let parseCode = 0;
  let parseOffset = 0n;
  try {
    parse(utf8("[1,")).dispose();
  } catch (error) {
    if (error instanceof JsonParseError) {
      parseCode = error.code;
      parseOffset = error.offset;
    } else throw error;
  }
  console.log(
    `CASE parse_bad null=${parseCode === 1 ? 1 : 0} code=${parseCode} offset=${parseOffset}`,
  );
  expect(
    parseCode === ERROR_CODES.UnexpectedEnd && parseOffset === 3n,
    "parse bad -> JsonParseError code1@3",
  );

  // NULL-handle behaviour of the raw accessors (null handle).
  const lib = loadNative();
  const sPtr = koffi.alloc("uint64", 1);
  const lPtr = koffi.alloc("uint64", 1);
  let nullsOk = false;
  try {
    nullsOk =
      lib.valueType(null) === VALUE_KINDS.Invalid &&
      lib.stringSpan(null, sPtr, lPtr) === 0 &&
      lib.numberSpan(null, sPtr, lPtr) === 0 &&
      lib.arrayItem(null, 0n, sPtr, lPtr) === 0 &&
      lib.objectGet(null, utf8("a"), 1n, sPtr, lPtr) === 0 &&
      BigInt(lib.arrayLen(null)) === 0n &&
      Number.isNaN(lib.numberF64(null));
  } finally {
    koffi.free(sPtr);
    koffi.free(lPtr);
  }
  console.log(`CASE null_handle ok=${nullsOk ? 1 : 0}`);
  expect(nullsOk, "NULL handle accessors");

  // Version mismatch fails with a clear message.
  let mismatchRejected = false;
  let mismatchMessage = "";
  try {
    checkAbiVersion(999);
  } catch (error) {
    if (error instanceof JsonAbiVersionError) {
      mismatchRejected =
        error.actual === 999 &&
        error.expected === SUPPORTED_ABI_VERSION &&
        error.message.includes("ABI version mismatch");
      mismatchMessage = error.message;
    }
  }
  console.log(`CASE version_mismatch rejected=${mismatchRejected ? 1 : 0}`);
  console.log(`CASE version_mismatch_message ${mismatchMessage}`);
  expect(mismatchRejected, "version mismatch rejected clearly");

  // Lifecycle: double dispose is a no-op; use after dispose throws
  // instead of calling into a freed native handle.
  const liveBefore = liveHandleCount();
  const disposed = parse(utf8("1"));
  disposed.dispose();
  disposed.dispose();
  const doubleDisposeOk = disposed.disposed === true && liveHandleCount() === liveBefore;
  let threwAfterDispose = false;
  try {
    void disposed.valueKind;
  } catch {
    threwAfterDispose = true;
  }
  console.log(
    `CASE dispose_semantics double_dispose_ok=${doubleDisposeOk ? 1 : 0} use_after_dispose_throws=${threwAfterDispose ? 1 : 0}`,
  );
  expect(doubleDisposeOk, "double dispose frees exactly once");
  expect(threwAfterDispose, "use after dispose throws");

  expect(liveHandleCount() === 0, "live handles return to 0");
  return done("NODE_TESTS_OK") ? 0 : 4;
}

// ---- AC1: real documents ------------------------------------------
function runReal(dir) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  expect(files.length === 20, `real dir holds 20 documents, found ${files.length}`);
  let checked = 0;
  for (const file of files) {
    const bytes = new Uint8Array(readFileSync(join(dir, file)));
    const err = validate(bytes);
    let parsesNative = true;
    try {
      JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      parsesNative = false;
    }
    let kind = -1;
    let agrees;
    if (err === null) {
      const doc = parse(bytes);
      try {
        kind = doc.valueKind;
      } finally {
        doc.dispose();
      }
      agrees = parsesNative;
    } else {
      agrees = !parsesNative;
    }
    checked++;
    console.log(
      `CASE real file=${file} bytes=${bytes.length} valid=${err === null ? 1 : 0} kind=${kind} native_agrees=${agrees ? 1 : 0}`,
    );
    expect(bytes.length >= 1024 && bytes.length <= 1024 * 1024, `${file} size 1KiB-1MiB`);
    expect(agrees, `${file} wrapper verdict equals JSON.parse verdict`);
  }
  console.log(`REAL_CHECKED count=${checked} live_handles=${liveHandleCount()}`);
  expect(liveHandleCount() === 0, "live handles return to 0 after real docs");
  return done("REAL_OK") ? 0 : 4;
}

// ---- AC3: callback against the E07-S01 probe .so only -------------
function runProbe(probePath) {
  const lib = koffi.load(probePath);
  const probeAdd = lib.func("uint64 probe_add(uint64 x, uint64 y)");
  const cbType = koffi.proto("uint64 HarnessProbeCallback(uint64 value)");
  const apply = lib.func("uint64 probe_apply(HarnessProbeCallback *cb, uint64 value)");
  // Transient callback: probe_apply invokes it synchronously while
  // it runs, so the JS function itself is passed (koffi docs).
  // (koffi 3.5.1's callback trampoline recurses against the Rattle
  // probe .so on linux-x64 -- reproduced on r141, works against a
  // C stub -- which is why the pin is the 2.16.4 line; see NOTICE.)
  const add = Number(probeAdd(40n, 2n));
  const applied = Number(apply((value) => BigInt(value) * 10n + 1n, 5n)); // cb(5)=51 plus probe_add(5,1)=6
  console.log(`CASE probe_callback add_40_2=${add} apply_cb_5=${applied}`);
  expect(add === 42, "probe_add(40,2)==42");
  expect(applied === 57, "probe_apply(cb,5)==57");
  return done("PROBE_OK") ? 0 : 4;
}

// ---- AC2: 1,000,000 calls, RSS growth < 5% -------------------------
function rssKb() {
  for (const line of readFileSync("/proc/self/status", "utf8").split("\n")) {
    if (line.startsWith("VmRSS:")) {
      const parts = line.split(/\s+/).filter(Boolean);
      return Number(parts[1]);
    }
  }
  throw new Error("VmRSS not found in /proc/self/status");
}
const STRESS_INPUTS = [
  utf8('[1, 2.5, "x"]'),
  utf8('{"a":1,"b":[2,3]}'),
  utf8("-0.5e-2"),
  utf8('"stress"'),
];
function runCalls(count) {
  for (let i = 0; i < count; i++) {
    const input = STRESS_INPUTS[i % STRESS_INPUTS.length];
    const error = validate(input);
    if (error !== null)
      throw new Error(`validate failed in stress loop: code=${error.code} offset=${error.offset}`);
    const doc = parse(input);
    try {
      void doc.valueKind;
      void doc.arrayLength;
      void doc.numberF64;
    } finally {
      doc.dispose();
    }
  }
}
function runStress() {
  // V8/koffi steady-state warm-up, not counted (same rationale as
  // the .NET harness): allocator/heap one-off growth during the
  // warm-up must not land inside the measured loop. The measured
  // loop is chunked and prints every chunk, so a real leak still
  // shows as growth there. AC samples are at measured call
  // 100,000 and 1,000,000.
  runCalls(200_000);
  console.log(`STRESS_WARMUP calls=200000 rss_kb=${rssKb()} live_handles=${liveHandleCount()}`);
  let rss100k = 0;
  let rss1m = 0;
  for (let chunk = 1; chunk <= 10; chunk++) {
    runCalls(100_000);
    if (typeof globalThis.gc === "function") globalThis.gc();
    const rss = rssKb();
    console.log(`STRESS_CHUNK chunk=${chunk} calls=${chunk * 100_000} rss_kb=${rss}`);
    if (chunk === 1) rss100k = rss;
    if (chunk === 10) rss1m = rss;
  }
  const live = liveHandleCount();
  const freed = freedHandleCount();
  const growthPct = rss100k === 0 ? Infinity : ((rss1m - rss100k) * 100) / rss100k;
  console.log(
    `STRESS rss_at_100k_kb=${rss100k} rss_at_1m_kb=${rss1m} growth_pct=${growthPct.toFixed(2)} live_handles=${live} freed_handles=${freed}`,
  );
  expect(growthPct < 5.0, "RSS growth 100k->1M under 5%");
  expect(live === 0, "live handles return to 0 after stress");
  expect(freed >= 1_000_000, "every handle freed through free_handle");
  return done("STRESS_OK") ? 0 : 4;
}

function main(argv) {
  try {
    if (argv[0] === "--stress") return runStress();
    if (argv[0] === "--probe") {
      if (argv[1] === undefined) {
        console.error("[node-harness] --probe needs a .so path");
        return 3;
      }
      return runProbe(argv[1]);
    }
    if (argv[0] === "--load-only") {
      ensureLoaded();
      // Measured, not the constant: with the load-time check removed
      // a stub .so would print LOAD_OK abi=999 here and the
      // load-level test would go red on both rc and output.
      console.log(`LOAD_OK abi=${loadNative().abiVersion()}`);
      return 0;
    }
    if (argv[0] === "--real") {
      if (argv[1] === undefined) {
        console.error("[node-harness] --real needs a directory");
        return 3;
      }
      return runReal(argv[1]);
    }
    return runCases();
  } catch (error) {
    console.error("[node-harness]", error);
    return 5;
  }
}

process.exit(main(process.argv.slice(2)));
