// MOCK seam fixture — benchmark results (E06 milestone: NO run exists yet).
// `null` = first run pending. The populated shape is documented here for the
// hydration step (E05 results + E06-S07); it is never instantiated with numbers.

export interface BenchArmResult {
  id: 'skott' | 'plain-rt' | 'rattle-no-mcp' | 'verus';
  median: number;
  min: number;
  max: number;
  failed: number;
  seeds: number;
}

export interface BenchFailure {
  run: string;
  status: 'failed' | 'capped';
  note: string;
}

export interface BenchResults {
  tag: string;
  date: string;
  host: string;
  pins: Record<string, string>;
  arms: BenchArmResult[];
  failures: BenchFailure[];
}

/** Absent results = pending state everywhere. No illustrative numbers exist in this milestone. */
export const benchResults: BenchResults | null = null;

export const benchArms = [
  { id: 'skott', label: 'Skott syntax', sub: 'median ± spread', pattern: 'solid1' },
  { id: 'plain-rt', label: 'plain .rt', sub: undefined, pattern: 'solid2' },
  { id: 'rattle-no-mcp', label: 'Rattle without MCP', sub: undefined, pattern: 'hatch' },
  { id: 'verus', label: 'Verus', sub: undefined, pattern: 'dots' },
] as const;
