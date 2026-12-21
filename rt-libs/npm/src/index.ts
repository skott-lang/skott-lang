// @skott-lang/json -- Node wrapper over libskott_json.so via koffi.
//
// linux-x64 (glibc) only. The native ABI version is asserted at
// load, before any other native call; a mismatch throws
// JsonAbiVersionError instead of calling into an incompatible
// binary. The library path may be overridden with SKOTT_JSON_SO,
// which fails closed when set but missing (never a fallback to
// another copy). Wording that may be published: "core proved,
// boundary tested (1M calls, fuzz)"; the joined .so is not covered
// by a theorem.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import koffi, { type IKoffiCType, type IKoffiLib } from "koffi";

/** ABI version this wrapper was built against (SKOTT_JSON_ABI_VERSION). */
export const SUPPORTED_ABI_VERSION = 1;

/** Stable error codes from the JSON core (rt-libs/json/README.md). */
export const ERROR_CODES = {
  Ok: 0,
  UnexpectedEnd: 1,
  BadToken: 2,
  BadString: 3,
  Depth: 4,
  BadEscape: 5,
  BadUtf8: 6,
  BadNumber: 7,
  BadLiteral: 8,
} as const;

/** Top-level value kinds reported by the native library. */
export const VALUE_KINDS = {
  Null: 0,
  Bool: 1,
  Number: 2,
  String: 3,
  Array: 4,
  Object: 5,
  Invalid: 6,
} as const;

/** The native error record `{code: u32, offset: u64}`. */
export interface SkottJsonError {
  code: number;
  offset: bigint;
}

/** A byte span (start, length) into the input given to parse(). */
export interface JsonSpan {
  start: bigint;
  length: bigint;
}

/** Thrown at load when the native library reports another ABI version. */
export class JsonAbiVersionError extends Error {
  readonly actual: number;
  readonly expected: number;
  constructor(actual: number, expected: number) {
    super(
      `SkottLang.Json native ABI version mismatch: library reports ${actual}, ` +
        `this wrapper requires ${expected}. Replace libskott_json.so with the ` +
        `linux-x64 (glibc) build shipped in this package.`,
    );
    this.name = "JsonAbiVersionError";
    this.actual = actual;
    this.expected = expected;
  }
}

/** Thrown by parse() on invalid input; carries the stable native code/offset. */
export class JsonParseError extends Error {
  readonly code: number;
  readonly offset: bigint;
  constructor(code: number, offset: bigint) {
    super(`invalid JSON: error code ${code} at byte offset ${offset}`);
    this.name = "JsonParseError";
    this.code = code;
    this.offset = offset;
  }
}

/** Fail unless `actual` is the ABI version this wrapper supports. */
export function checkAbiVersion(actual: number): void {
  if (!Number.isInteger(actual) || actual < 0) {
    throw new TypeError(`[skott-json] ABI version must be a non-negative integer, got ${actual}`);
  }
  if (actual !== SUPPORTED_ABI_VERSION) {
    throw new JsonAbiVersionError(actual, SUPPORTED_ABI_VERSION);
  }
}

/**
 * Fail unless the host is linux-x64. `simulate` exists so tests can
 * exercise the rejection without a non-Linux host (AC5). The error
 * always names the supported platform instead of surfacing a raw
 * loader crash.
 */
export function assertSupportedPlatform(platform: string, arch: string): void {
  if (platform !== "linux" || arch !== "x64") {
    throw new Error(
      `@skott-lang/json is linux-x64 (glibc) only: this host is ${platform}-${arch}. ` +
        `Refusing to load libskott_json.so.`,
    );
  }
}

/**
 * Resolve the .so to load. SKOTT_JSON_SO set-but-missing —
 * including set-but-empty — fails closed naming the variable
 * (never falls through to another copy); unset resolves the
 * bundled linux-x64 asset next to this package, which likewise
 * must exist.
 */
export function resolveLibraryPath(
  override: string | undefined = process.env["SKOTT_JSON_SO"],
  packageRoot: string = dirname(dirname(fileURLToPath(import.meta.url))),
): string {
  if (override === "") {
    throw new Error(
      `SKOTT_JSON_SO is set but empty; refusing to fall back to another ` +
        `libskott_json.so. Unset SKOTT_JSON_SO or set it to an explicit path.`,
    );
  }
  if (override !== undefined) {
    if (!existsSync(override)) {
      throw new Error(
        `SKOTT_JSON_SO is set to '${override}' but no such file exists; ` +
          `refusing to fall back to another libskott_json.so.`,
      );
    }
    return override;
  }
  const bundled = join(packageRoot, "native", "libskott_json.so");
  if (!existsSync(bundled)) {
    throw new Error(
      `libskott_json.so not found at '${bundled}'; this @skott-lang/json install ` +
        `does not contain the linux-x64 (glibc) native asset. ` +
        `Set SKOTT_JSON_SO to an explicit libskott_json.so path.`,
    );
  }
  return bundled;
}

// --- koffi surface -------------------------------------------------
// koffi's own typings describe functions loosely (`any` args);
// these casts pin the frozen C ABI shapes from skott_json.h.

// koffi 2.x represents C pointers as opaque JS objects and a
// NULL pointer return as JS null (verified on r141 against the
// real .so); lengths stay BigInt for uint64 parameters.
type NativePtr = object;
type NativeHandle = object;
type NativeAbiVersion = () => number;
type NativeValidate = (bytes: Uint8Array, len: bigint, out: NativePtr) => number;
type NativeParse = (bytes: Uint8Array, len: bigint, out: NativePtr) => NativeHandle | null;
type NativeFreeHandle = (handle: NativeHandle) => void;
type NativeValueType = (handle: NativeHandle) => number;
type NativeSpanOut = (handle: NativeHandle, start: NativePtr, len: NativePtr) => number;
type NativeArrayItem = (
  handle: NativeHandle,
  index: bigint,
  start: NativePtr,
  len: NativePtr,
) => number;
type NativeObjectGet = (
  handle: NativeHandle,
  key: Uint8Array,
  keyLen: bigint,
  start: NativePtr,
  len: NativePtr,
) => number;
type NativeNumberF64 = (handle: NativeHandle) => number;
type NativeArrayLen = (handle: NativeHandle) => number | bigint;

interface NativeLib {
  abiVersion: NativeAbiVersion;
  validate: NativeValidate;
  parse: NativeParse;
  freeHandle: NativeFreeHandle;
  valueType: NativeValueType;
  stringSpan: NativeSpanOut;
  numberSpan: NativeSpanOut;
  numberF64: NativeNumberF64;
  arrayLen: NativeArrayLen;
  arrayItem: NativeArrayItem;
  objectGet: NativeObjectGet;
  errorType: IKoffiCType;
}

// Cached on globalThis under a Symbol.for key: an app with several
// bundle copies of this wrapper must share one loaded library (and
// one live-handle balance), never desync per copy.
const CACHE_KEY = Symbol.for("skott-lang.json.native.v1");
interface NativeCache {
  lib: NativeLib;
  liveHandles: number;
  freedHandles: number;
}
function peekCache(): NativeCache | undefined {
  return (globalThis as Record<symbol, unknown>)[CACHE_KEY] as NativeCache | undefined;
}
function cache(): NativeCache {
  const g = globalThis as Record<symbol, unknown>;
  let entry = g[CACHE_KEY] as NativeCache | undefined;
  if (entry === undefined) {
    entry = { lib: loadNative(), liveHandles: 0, freedHandles: 0 };
    g[CACHE_KEY] = entry;
  }
  return entry;
}

/** Resolve, load and ABI-check the native library (once). */
export function loadNative(options?: {
  platform?: string;
  arch?: string;
  soPath?: string;
}): NativeLib {
  assertSupportedPlatform(options?.platform ?? process.platform, options?.arch ?? process.arch);
  // Already loaded in this process (possibly via another bundle
  // copy): reuse it rather than re-registering koffi types.
  const existing = peekCache();
  if (existing !== undefined) return existing.lib;
  const path = resolveLibraryPath(options?.soPath ?? process.env["SKOTT_JSON_SO"]);
  let lib: IKoffiLib;
  try {
    lib = koffi.load(path);
  } catch (error) {
    console.error("[skott-json] koffi.load failed", error);
    throw new Error(
      `failed to load libskott_json.so from '${path}' (linux-x64 (glibc) only package): ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
  }
  // ABI assertion is the first native call after dlopen: a stub or
  // stale binary fails here, before any parse-shaped call exists.
  const abiVersion = lib.func("uint32 skott_json_abi_version()") as NativeAbiVersion;
  checkAbiVersion(abiVersion());

  const errorType = koffi.struct("SkottJsonError", { code: "uint32", offset: "uint64" });
  if (koffi.sizeof(errorType) !== 16 || koffi.offsetof(errorType, "offset") !== 8) {
    throw new Error(
      `[skott-json] koffi SkottJsonError layout is size=${koffi.sizeof(errorType)} ` +
        `offset@=${koffi.offsetof(errorType, "offset")}, expected size=16 offset@=8 (frozen ABI)`,
    );
  }
  koffi.opaque("skott_json_document");
  return {
    abiVersion,
    validate: lib.func(
      "uint32 skott_json_validate(const uint8 *ptr, uint64 len, SkottJsonError *out)",
    ) as NativeValidate,
    parse: lib.func(
      "skott_json_document *skott_json_parse(const uint8 *ptr, uint64 len, SkottJsonError *out)",
    ) as NativeParse,
    freeHandle: lib.func(
      "void skott_json_free_handle(skott_json_document *handle)",
    ) as NativeFreeHandle,
    valueType: lib.func(
      "uint32 skott_json_value_type(skott_json_document *handle)",
    ) as NativeValueType,
    stringSpan: lib.func(
      "uint32 skott_json_string_span(skott_json_document *handle, uint64 *start_out, uint64 *len_out)",
    ) as NativeSpanOut,
    numberSpan: lib.func(
      "uint32 skott_json_number_span(skott_json_document *handle, uint64 *start_out, uint64 *len_out)",
    ) as NativeSpanOut,
    numberF64: lib.func(
      "double skott_json_number_f64(skott_json_document *handle)",
    ) as NativeNumberF64,
    arrayLen: lib.func(
      "uint64 skott_json_array_len(skott_json_document *handle)",
    ) as NativeArrayLen,
    arrayItem: lib.func(
      "uint32 skott_json_array_item(skott_json_document *handle, uint64 idx, uint64 *start_out, uint64 *len_out)",
    ) as NativeArrayItem,
    objectGet: lib.func(
      "uint32 skott_json_object_get(skott_json_document *handle, const uint8 *key, uint64 key_len, uint64 *start_out, uint64 *len_out)",
    ) as NativeObjectGet,
    errorType,
  };
}

/** Force the load-time platform + ABI assertions to run now. */
export function ensureLoaded(): void {
  cache();
}

function decodeError(ptr: NativePtr, lib: NativeLib): SkottJsonError {
  const decoded = koffi.decode(ptr, lib.errorType) as { code: number; offset: bigint | number };
  return { code: decoded.code, offset: BigInt(decoded.offset) };
}

function assertBytes(bytes: Uint8Array, fn: string): void {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError(
      `[skott-json] ${fn} expects a Uint8Array, got ${bytes === null ? "null" : typeof bytes}`,
    );
  }
}

/**
 * Validate raw bytes. Returns null when valid, else the first
 * error as the native `{code, offset}` record.
 */
export function validate(bytes: Uint8Array): SkottJsonError | null {
  assertBytes(bytes, "validate");
  const entry = cache();
  const out = koffi.alloc(entry.lib.errorType, 1) as NativePtr;
  try {
    const rc = entry.lib.validate(bytes, BigInt(bytes.byteLength), out);
    return rc === ERROR_CODES.Ok ? null : decodeError(out, entry.lib);
  } finally {
    koffi.free(out);
  }
}

/** Live native handles (leak check for tests/hosts). */
export function liveHandleCount(): number {
  return cache().liveHandles;
}

/** Handles freed through the library's own free function so far. */
export function freedHandleCount(): number {
  return cache().freedHandles;
}

/**
 * A parsed JSON document. Owns a copy of the input bytes (spans
 * returned by accessors index into it) and the native handle.
 * `bytes` is that owned copy: callers must not mutate it —
 * mutation would desync bytesOf(span) from the native spans.
 * dispose() frees the handle exactly once through the library's
 * own `skott_json_free_handle`; any use after dispose throws
 * instead of calling into a freed handle.
 */
export class JsonDocument {
  readonly bytes: Uint8Array;
  #handle: NativeHandle | null;
  #disposed = false;
  readonly #entry: NativeCache;

  constructor(bytes: Uint8Array, handle: NativeHandle, entry: NativeCache) {
    this.bytes = bytes;
    this.#handle = handle;
    this.#entry = entry;
  }

  #withHandle<T>(call: (handle: NativeHandle) => T): T {
    if (this.#disposed || this.#handle === null) {
      throw new Error("JsonDocument used after dispose/free");
    }
    return call(this.#handle);
  }

  #spanOut(
    call: (handle: NativeHandle, start: NativePtr, len: NativePtr) => number,
  ): JsonSpan | undefined {
    const handle = this.#withHandle((h) => h);
    const startPtr = koffi.alloc("uint64", 1) as NativePtr;
    const lenPtr = koffi.alloc("uint64", 1) as NativePtr;
    try {
      if (call(handle, startPtr, lenPtr) !== 1) return undefined;
      return {
        start: BigInt(koffi.decode(startPtr, "uint64") as number | bigint),
        length: BigInt(koffi.decode(lenPtr, "uint64") as number | bigint),
      };
    } finally {
      koffi.free(startPtr);
      koffi.free(lenPtr);
    }
  }

  get valueKind(): number {
    return this.#withHandle((h) => this.#entry.lib.valueType(h));
  }

  get arrayLength(): bigint {
    return this.#withHandle((h) => BigInt(this.#entry.lib.arrayLen(h)));
  }

  get numberF64(): number {
    return this.#withHandle((h) => this.#entry.lib.numberF64(h));
  }

  tryStringSpan(): JsonSpan | undefined {
    return this.#spanOut((h, s, l) => this.#entry.lib.stringSpan(h, s, l));
  }

  tryNumberSpan(): JsonSpan | undefined {
    return this.#spanOut((h, s, l) => this.#entry.lib.numberSpan(h, s, l));
  }

  tryArrayItem(index: bigint | number): JsonSpan | undefined {
    const idx = BigInt(index);
    if (idx < 0n) throw new RangeError(`[skott-json] array index must be >= 0, got ${idx}`);
    return this.#spanOut((h, s, l) => this.#entry.lib.arrayItem(h, idx, s, l));
  }

  tryObjectGet(key: Uint8Array | string): JsonSpan | undefined {
    const keyBytes = typeof key === "string" ? new TextEncoder().encode(key) : key;
    assertBytes(keyBytes, "tryObjectGet");
    return this.#spanOut((h, s, l) =>
      this.#entry.lib.objectGet(h, keyBytes, BigInt(keyBytes.byteLength), s, l),
    );
  }

  /** The bytes of a span previously returned by an accessor. */
  bytesOf(span: JsonSpan): Uint8Array {
    if (this.#disposed) throw new Error("JsonDocument used after dispose/free");
    if (
      span.start < 0n ||
      span.length < 0n ||
      span.start + span.length > BigInt(this.bytes.byteLength)
    ) {
      throw new RangeError(
        `[skott-json] span ${span.start}:${span.length} is outside the document bytes (${this.bytes.byteLength})`,
      );
    }
    return this.bytes.subarray(Number(span.start), Number(span.start + span.length));
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** Free the native handle exactly once; further calls are no-ops. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const handle = this.#handle;
    this.#handle = null;
    if (handle !== null) this.#entry.lib.freeHandle(handle);
    this.#entry.liveHandles -= 1;
    this.#entry.freedHandles += 1;
  }
}

/**
 * Parse raw bytes into an owned document, or throw JsonParseError
 * with the stable code/offset. Accepts exactly the inputs
 * validate() accepts.
 */
export function parse(bytes: Uint8Array): JsonDocument {
  assertBytes(bytes, "parse");
  const entry = cache();
  const copy = new Uint8Array(bytes);
  const out = koffi.alloc(entry.lib.errorType, 1) as NativePtr;
  try {
    const raw = entry.lib.parse(copy, BigInt(copy.byteLength), out);
    if (raw === null) {
      const err = decodeError(out, entry.lib);
      throw new JsonParseError(err.code, err.offset);
    }
    entry.liveHandles += 1;
    return new JsonDocument(copy, raw, entry);
  } finally {
    koffi.free(out);
  }
}
