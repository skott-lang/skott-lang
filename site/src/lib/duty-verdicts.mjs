// Jeeves duty labels (E06-S08 AC4), read from the machine-readable
// E04 gate file `docs/gates/E04-duty-verdicts.json`:
//   {"schemaVersion":1,"duties":{"<duty>":{"label":"stable"|"experimental","evidence":"<path>",...}}}
// E04-S05 writes that file in parallel, so it may not exist yet.
// Fail-closed rule: an absent file, an unreadable/invalid file, a
// wrong schemaVersion, or a duty missing from (or malformed in) the
// file resolves to "not yet proven" — never "stable", never a claim
// that the duty works.

export const DUTY_VERDICT_PATH = 'docs/gates/E04-duty-verdicts.json';

/** The four Jeeves duties shown on P4 (id, display label). */
export const DUTY_CATALOG = [
  { id: 'nl-command', label: 'Natural language to command and flags' },
  { id: 'repair', label: 'Read checker errors and pick a repair strategy' },
  { id: 'proof-strategy', label: 'Pick lemmas and a proof strategy' },
  { id: 'escalate', label: 'Decide when to escalate to a big model' },
];

export const NOT_YET_PROVEN = 'not-yet-proven';
export const NOT_YET_PROVEN_LABEL = 'Not yet proven';

/**
 * Parse gate-file text into a Map<id, 'stable'|'experimental'>.
 * Returns null (fail closed, all duties unproven) when the text is
 * absent, invalid JSON, the wrong shape, or schemaVersion !== 1.
 * A duty whose entry is malformed is simply absent from the map, so
 * that duty alone resolves to "not yet proven".
 */
export function parseDutyVerdicts(text) {
  if (typeof text !== 'string' || text.trim() === '') return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.schemaVersion !== 1) return null;
  const duties = parsed.duties;
  if (!duties || typeof duties !== 'object' || Array.isArray(duties)) return null;
  const verdicts = new Map();
  for (const [id, entry] of Object.entries(duties)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (entry.label === 'stable' || entry.label === 'experimental') {
      verdicts.set(id, entry.label);
    }
  }
  return verdicts;
}

/** Verdict for one duty: the file's label when present, else "not yet proven". */
export function dutyVerdict(verdicts, dutyId) {
  const label = verdicts?.get?.(dutyId);
  return label === 'stable' || label === 'experimental' ? label : NOT_YET_PROVEN;
}

/** Resolve the P4 duty rows from raw gate-file text (null = file absent). */
export function resolveDuties(text, catalog = DUTY_CATALOG) {
  const verdicts = parseDutyVerdicts(text);
  return catalog.map((duty) => ({
    id: duty.id,
    label: duty.label,
    verdict: dutyVerdict(verdicts, duty.id),
  }));
}

/**
 * Intro text for the Jeeves duties, derived from the same resolved
 * verdicts that render the duty labels below it. While any duty is
 * unproven the duties are described as planned — never in the
 * present tense as working; the verdict sentence is a single
 * sentence and makes no claim that a duty works. Only when every
 * duty carries a gate verdict does the present-tense description
 * appear.
 */
export function dutyIntroText(duties) {
  const list = Array.isArray(duties) ? duties : [];
  const proven = list.filter(
    (d) => d && (d.verdict === 'stable' || d.verdict === 'experimental'),
  ).length;
  const unproven = list.length - proven;
  if (list.length > 0 && unproven === 0) {
    return 'turns a request into the right command, reads checker errors, picks a repair strategy, and escalates only when needed. Each duty is shown with its gate verdict.';
  }
  if (proven === 0) {
    return 'is planned to turn a request into the right command, read checker errors, pick a repair strategy, and escalate only when needed. Each duty is shown as not yet proven until its gate verdict lands.';
  }
  return 'is planned to turn a request into the right command, read checker errors, pick a repair strategy, and escalate only when needed. Each duty is shown with its gate verdict; duties without a verdict are shown as not yet proven.';
}

/** Display label for a resolved verdict token. */
export function dutyVerdictLabel(verdict) {
  if (verdict === 'stable') return 'Stable';
  if (verdict === 'experimental') return 'Experimental';
  return NOT_YET_PROVEN_LABEL;
}
