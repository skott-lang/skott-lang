export const DUTY_VERDICT_PATH: string;
export const NOT_YET_PROVEN: 'not-yet-proven';
export const NOT_YET_PROVEN_LABEL: string;
export interface DutyCatalogEntry {
  id: string;
  label: string;
}
export const DUTY_CATALOG: DutyCatalogEntry[];
export type DutyVerdict = 'stable' | 'experimental' | 'not-yet-proven';
export interface ResolvedDuty extends DutyCatalogEntry {
  verdict: DutyVerdict;
}
export function parseDutyVerdicts(text: string | null | undefined): Map<string, 'stable' | 'experimental'> | null;
export function dutyVerdict(
  verdicts: Map<string, 'stable' | 'experimental'> | null | undefined,
  dutyId: string,
): DutyVerdict;
export function resolveDuties(text: string | null | undefined, catalog?: DutyCatalogEntry[]): ResolvedDuty[];
export function dutyVerdictLabel(verdict: DutyVerdict): string;
export function dutyIntroText(duties: readonly ResolvedDuty[]): string;
