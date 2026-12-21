// Benchmark results parsing + per-arm aggregation (E06-S07), extracted from
// the data seam so the fail-closed branches are unit-testable in plain Node.
// The input file is `bench/results.json`, whose shape is the frozen protocol
// BenchReportSchema (BENCH_SCHEMA_VERSION 2 in packages/protocol; the bench
// package re-exports it as BenchResultsSchema and `parseBenchResults`).
// Absent file (null/undefined) = first run pending. A present but malformed
// or invalid file throws a named error — the build fails closed instead of
// rendering partial or invented numbers.

export const BENCH_RESULTS_PATH = 'bench/results.json';
export const BENCH_MANIFEST_PATH = 'bench/manifest.json';

/** Fixed arm order and display facts (protocol BenchArm ids). */
export const BENCH_ARM_ORDER = [
  { id: 'skott', label: 'Skott syntax', sub: 'median ± spread', pattern: 'solid1' },
  { id: 'rt', label: 'plain .rt', sub: undefined, pattern: 'solid2' },
  { id: 'rattle-nomcp', label: 'Rattle without MCP', sub: undefined, pattern: 'hatch' },
  { id: 'verus', label: 'Verus', sub: undefined, pattern: 'dots' },
];

const ARM_IDS = new Set(BENCH_ARM_ORDER.map((a) => a.id));
const SHA256 = /^[0-9a-f]{64}$/;

function fail(message) {
  throw new Error(`[data.getBenchResults] ${BENCH_RESULTS_PATH}: ${message} (fail closed)`);
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function checkKeys(obj, allowed, where) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) fail(`${where} has unknown field "${key}"`);
  }
}

function needString(obj, key, where) {
  if (typeof obj[key] !== 'string' || obj[key].length === 0) fail(`${where}.${key} must be a non-empty string`);
}

function needInt(obj, key, where, min = 0) {
  if (!Number.isInteger(obj[key]) || obj[key] < min) fail(`${where}.${key} must be an integer >= ${min}`);
}

function needSha(obj, key, where) {
  if (typeof obj[key] !== 'string' || !SHA256.test(obj[key])) fail(`${where}.${key} must be 64 lowercase hex chars`);
}

function validatePins(pins, where) {
  if (!isObject(pins)) fail(`${where} must be an object`);
  checkKeys(pins, ['verus', 'rust', 'z3'], where);
  if (!isObject(pins.verus)) fail(`${where}.verus must be an object`);
  checkKeys(pins.verus, ['version', 'releaseZipSha256', 'binarySha256'], `${where}.verus`);
  needString(pins.verus, 'version', `${where}.verus`);
  needSha(pins.verus, 'releaseZipSha256', `${where}.verus`);
  needSha(pins.verus, 'binarySha256', `${where}.verus`);
  if (!isObject(pins.rust)) fail(`${where}.rust must be an object`);
  checkKeys(pins.rust, ['toolchain', 'rustcSha256', 'rustcVersionOutputSha256'], `${where}.rust`);
  needString(pins.rust, 'toolchain', `${where}.rust`);
  needSha(pins.rust, 'rustcSha256', `${where}.rust`);
  needSha(pins.rust, 'rustcVersionOutputSha256', `${where}.rust`);
  if (!isObject(pins.z3)) fail(`${where}.z3 must be an object`);
  checkKeys(pins.z3, ['version', 'sha256'], `${where}.z3`);
  needString(pins.z3, 'version', `${where}.z3`);
  needSha(pins.z3, 'sha256', `${where}.z3`);
}

const TOKEN_KEYS = ['inputUncachedTokens', 'cacheWriteTokens', 'cacheReadTokens', 'outputTokens', 'reasoningTokens', 'totalTokens'];

function validateWall(wall, where) {
  if (!isObject(wall)) fail(`${where} must be an object`);
  checkKeys(wall, ['llmWaitMs', 'toolTimeMs'], where);
  needInt(wall, 'llmWaitMs', where);
  needInt(wall, 'toolTimeMs', where);
}

/**
 * Parse `bench/results.json` text (null/undefined = file absent -> null,
 * the pending state) into a validated report. Throws on malformed JSON
 * or any contract violation mirroring BenchReportSchema.
 * @param {string | null | undefined} text
 */
export function parseBenchResults(text) {
  if (text === null || text === undefined) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`[data.getBenchResults] ${BENCH_RESULTS_PATH} is not valid JSON (fail closed)`, { cause: error });
  }
  if (!isObject(parsed)) fail('report must be an object');
  checkKeys(parsed, ['schemaVersion', 'tag', 'generatedAt', 'runHost', 'buildHost', 'toolchain', 'timingComparability', 'cells', 'failures'], 'report');
  if (parsed.schemaVersion !== 2) fail(`schemaVersion must be 2 (BENCH_SCHEMA_VERSION), got ${JSON.stringify(parsed.schemaVersion)}`);
  needString(parsed, 'tag', 'report');
  needString(parsed, 'generatedAt', 'report');
  needString(parsed, 'runHost', 'report');
  needString(parsed, 'buildHost', 'report');
  validatePins(parsed.toolchain, 'report.toolchain');
  if (!['wall', 'cpu-seconds', 'mixed'].includes(parsed.timingComparability)) {
    fail('report.timingComparability must be "wall", "cpu-seconds" or "mixed"');
  }
  if (!Array.isArray(parsed.cells)) fail('report.cells must be an array');
  if (!Array.isArray(parsed.failures)) fail('report.failures must be an array');

  parsed.cells.forEach((cell, i) => {
    const where = `cells[${i}]`;
    if (!isObject(cell)) fail(`${where} must be an object`);
    checkKeys(cell, ['taskId', 'arm', 'modelSnapshotId', 'seeds', 'successCount', 'medianTotalTokens', 'minTotalTokens', 'maxTotalTokens', 'medianTokens', 'medianWall', 'medianCpuSeconds'], where);
    needString(cell, 'taskId', where);
    if (!ARM_IDS.has(cell.arm)) fail(`${where}.arm "${cell.arm}" is not a known arm`);
    needString(cell, 'modelSnapshotId', where);
    needInt(cell, 'seeds', where, 1);
    needInt(cell, 'successCount', where);
    if (cell.successCount > cell.seeds) fail(`${where}.successCount exceeds seeds`);
    needInt(cell, 'medianTotalTokens', where);
    needInt(cell, 'minTotalTokens', where);
    needInt(cell, 'maxTotalTokens', where);
    if (!(cell.minTotalTokens <= cell.medianTotalTokens && cell.medianTotalTokens <= cell.maxTotalTokens)) {
      fail(`${where} requires min <= median <= max total tokens`);
    }
    if (!isObject(cell.medianTokens)) fail(`${where}.medianTokens must be an object`);
    checkKeys(cell.medianTokens, TOKEN_KEYS, `${where}.medianTokens`);
    for (const key of TOKEN_KEYS) needInt(cell.medianTokens, key, `${where}.medianTokens`);
    validateWall(cell.medianWall, `${where}.medianWall`);
    if (cell.medianCpuSeconds !== undefined && (typeof cell.medianCpuSeconds !== 'number' || !Number.isFinite(cell.medianCpuSeconds) || cell.medianCpuSeconds < 0)) {
      fail(`${where}.medianCpuSeconds must be a finite number >= 0`);
    }
    if (parsed.timingComparability !== 'wall' && cell.medianCpuSeconds === undefined) {
      fail(`${where}.medianCpuSeconds is required when timingComparability is "${parsed.timingComparability}"`);
    }
  });

  parsed.failures.forEach((failure, i) => {
    const where = `failures[${i}]`;
    if (!isObject(failure)) fail(`${where} must be an object`);
    checkKeys(failure, ['resultId', 'taskId', 'arm', 'modelSnapshotId', 'seed', 'status', 'reasons'], where);
    needString(failure, 'resultId', where);
    needString(failure, 'taskId', where);
    if (!ARM_IDS.has(failure.arm)) fail(`${where}.arm "${failure.arm}" is not a known arm`);
    needString(failure, 'modelSnapshotId', where);
    needInt(failure, 'seed', where);
    if (!['failed', 'capped'].includes(failure.status)) fail(`${where}.status must be "failed" or "capped"`);
    if (!Array.isArray(failure.reasons) || failure.reasons.length === 0 || !failure.reasons.every((r) => typeof r === 'string' && r.length > 0)) {
      fail(`${where}.reasons must be a non-empty array of non-empty strings`);
    }
  });

  return parsed;
}

/**
 * Parse `bench/manifest.json` text (null/undefined = absent -> null).
 * Only the facts the page publishes are validated/kept: hosts and pin
 * versions. Toolchain install paths from the manifest are never
 * returned for rendering (they name run-host filesystem roots).
 * A present but malformed manifest fails closed.
 * @param {string | null | undefined} text
 */
export function parseBenchManifest(text) {
  if (text === null || text === undefined) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`[data.getBenchManifest] ${BENCH_MANIFEST_PATH} is not valid JSON (fail closed)`, { cause: error });
  }
  const manifestFail = (m) => {
    throw new Error(`[data.getBenchManifest] ${BENCH_MANIFEST_PATH}: ${m} (fail closed)`);
  };
  if (!isObject(parsed) || !isObject(parsed.hosts) || !isObject(parsed.pins)) {
    manifestFail('manifest must carry hosts and pins objects');
  }
  if (typeof parsed.hosts.buildHost !== 'string' || parsed.hosts.buildHost.length === 0) manifestFail('hosts.buildHost must be a non-empty string');
  if (typeof parsed.hosts.runHost !== 'string' || parsed.hosts.runHost.length === 0) manifestFail('hosts.runHost must be a non-empty string');
  // Validate pin checksums with the same rules as the results file, but
  // return versions/toolchain only — never paths or hashes as layout facts.
  try {
    validatePins(parsed.pins, 'manifest.pins');
  } catch (error) {
    throw new Error(`[data.getBenchManifest] ${BENCH_MANIFEST_PATH}: ${error.message} (fail closed)`, { cause: error });
  }
  return {
    buildHost: parsed.hosts.buildHost,
    runHost: parsed.hosts.runHost,
    pins: {
      verusVersion: parsed.pins.verus.version,
      rustToolchain: parsed.pins.rust.toolchain,
      z3Version: parsed.pins.z3.version,
    },
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Aggregate a validated report per arm (fixed BENCH_ARM_ORDER). Tokens:
 * median of the cell medians, min/max = the seed extremes recorded on
 * the cells. Wall: median of the per-cell median wall totals (llmWait +
 * toolTime), min/max = extremes of those cell medians. Success: summed
 * successCount over summed seeds. An arm with no cells yields nulls.
 */
export function aggregateArms(report) {
  return BENCH_ARM_ORDER.map(({ id, label, sub, pattern }) => {
    const cells = report.cells.filter((c) => c.arm === id);
    if (cells.length === 0) {
      return { id, label, sub, pattern, tokensMedian: null, tokensMin: null, tokensMax: null, wallMedianMs: null, wallMinMs: null, wallMaxMs: null, cpuMedianSeconds: null, successCount: 0, seeds: 0, cellCount: 0 };
    }
    const walls = cells.map((c) => c.medianWall.llmWaitMs + c.medianWall.toolTimeMs);
    const cpus = cells.filter((c) => c.medianCpuSeconds !== undefined).map((c) => c.medianCpuSeconds);
    return {
      id,
      label,
      sub,
      pattern,
      tokensMedian: median(cells.map((c) => c.medianTotalTokens)),
      tokensMin: Math.min(...cells.map((c) => c.minTotalTokens)),
      tokensMax: Math.max(...cells.map((c) => c.maxTotalTokens)),
      wallMedianMs: median(walls),
      wallMinMs: Math.min(...walls),
      wallMaxMs: Math.max(...walls),
      cpuMedianSeconds: cpus.length > 0 ? median(cpus) : null,
      successCount: cells.reduce((sum, c) => sum + c.successCount, 0),
      seeds: cells.reduce((sum, c) => sum + c.seeds, 0),
      cellCount: cells.length,
    };
  });
}

/** Distinct sorted values of a cell/failure field, for method facts. */
export function distinctSorted(values) {
  return [...new Set(values)].sort();
}

/** Deterministic integer grouping (en-US) without locale dependence. */
export function formatInt(n) {
  const sign = n < 0 ? '-' : '';
  const digits = String(Math.abs(Math.round(n)));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Wall milliseconds as seconds with one decimal, e.g. 150000 -> "150.0 s". */
export function formatWallMs(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** CPU-seconds with one decimal, e.g. 12.5 -> "12.5 CPU-s". */
export function formatCpuSeconds(s) {
  return `${s.toFixed(1)} CPU-s`;
}
