export const BENCH_RESULTS_PATH: string;
export const BENCH_MANIFEST_PATH: string;

export interface BenchArmOrderEntry {
  id: 'skott' | 'rt' | 'rattle-nomcp' | 'verus';
  label: string;
  sub?: string;
  pattern: 'solid1' | 'solid2' | 'hatch' | 'dots';
}
export const BENCH_ARM_ORDER: BenchArmOrderEntry[];

export interface BenchToolchainPins {
  verus: { version: string; releaseZipSha256: string; binarySha256: string };
  rust: { toolchain: string; rustcSha256: string; rustcVersionOutputSha256: string };
  z3: { version: string; sha256: string };
}
export interface BenchCell {
  taskId: string;
  arm: BenchArmOrderEntry['id'];
  modelSnapshotId: string;
  seeds: number;
  successCount: number;
  medianTotalTokens: number;
  minTotalTokens: number;
  maxTotalTokens: number;
  medianTokens: {
    inputUncachedTokens: number;
    cacheWriteTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    totalTokens: number;
  };
  medianWall: { llmWaitMs: number; toolTimeMs: number };
  medianCpuSeconds?: number;
}
export interface BenchFailure {
  resultId: string;
  taskId: string;
  arm: BenchArmOrderEntry['id'];
  modelSnapshotId: string;
  seed: number;
  status: 'failed' | 'capped';
  reasons: string[];
}
export interface BenchResults {
  schemaVersion: 2;
  tag: string;
  generatedAt: string;
  runHost: string;
  buildHost: string;
  toolchain: BenchToolchainPins;
  timingComparability: 'wall' | 'cpu-seconds' | 'mixed';
  cells: BenchCell[];
  failures: BenchFailure[];
}
export interface BenchManifestFacts {
  buildHost: string;
  runHost: string;
  pins: { verusVersion: string; rustToolchain: string; z3Version: string };
}
export interface BenchArmAggregate {
  id: BenchArmOrderEntry['id'];
  label: string;
  sub?: string;
  pattern: BenchArmOrderEntry['pattern'];
  tokensMedian: number | null;
  tokensMin: number | null;
  tokensMax: number | null;
  wallMedianMs: number | null;
  wallMinMs: number | null;
  wallMaxMs: number | null;
  cpuMedianSeconds: number | null;
  successCount: number;
  seeds: number;
  cellCount: number;
}

export function parseBenchResults(text: string | null | undefined): BenchResults | null;
export function parseBenchManifest(text: string | null | undefined): BenchManifestFacts | null;
export function aggregateArms(report: BenchResults): BenchArmAggregate[];
export function distinctSorted(values: string[]): string[];
export function formatInt(n: number): string;
export function formatWallMs(ms: number): string;
export function formatCpuSeconds(s: number): string;
