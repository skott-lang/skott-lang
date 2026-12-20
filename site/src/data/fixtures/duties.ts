// MOCK seam fixture — Jeeves duties (stand-in for the E04 gate file).
// No gate file exists yet, so every duty is Experimental (PRD S08 AC4).

export interface Duty {
  id: string;
  label: string;
  verdict: 'stable' | 'experimental';
  mock: true;
}

export const duties: Duty[] = [
  { id: 'nl-command', label: 'Natural language to command and flags', verdict: 'experimental', mock: true },
  { id: 'repair', label: 'Read checker errors and pick a repair strategy', verdict: 'experimental', mock: true },
  { id: 'proof-strategy', label: 'Pick lemmas and a proof strategy', verdict: 'experimental', mock: true },
  { id: 'escalate', label: 'Decide when to escalate to a big model', verdict: 'experimental', mock: true },
];
