export interface ProofTickRecord {
  id?: string;
  kind?: string;
  line: number;
  statement: string;
  status: "proved" | "failed";
}

export interface BakedProofLike {
  id?: string;
  ticks?: ProofTickRecord[];
  stamp?: { compilerRev?: string; date?: string };
}

export interface ProofPopoverData {
  rev7?: string;
  date?: string;
  rtHref?: string;
}

export const CHECKED_WORDING: string;
export const PROVED_TICK_CLASS: string;
export const PROVED_TICK_STATIC_CLASS: string;
export const FAILED_TICK_CLASS: string;

export function tickDelayMs(sequenceIndex: number): number;
export function ticksByLine(proof: BakedProofLike | null | undefined): Map<number, ProofTickRecord>;
export function normaliseBase(base?: string | null): string;
export function proofPopoverData(
  proof: BakedProofLike | null | undefined,
  base?: string,
): ProofPopoverData;
export function proofMetaLine(data?: ProofPopoverData): string;
export function readBakedProof(root: string, id: string): BakedProofLike | null;
export function checkGlyphHast(size?: number): unknown;
export function circleXGlyphHast(size?: number): unknown;
export function tickHast(tick: ProofTickRecord, pop?: ProofPopoverData, sequenceIndex?: number): unknown;
export function tickListItemHast(tick: ProofTickRecord, pop?: ProofPopoverData): unknown;
export function tickListNoscriptHast(ticks: ProofTickRecord[], pop?: ProofPopoverData): unknown;
