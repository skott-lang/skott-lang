/**
 * NL->command duty label (E04-S05).
 *
 * The single source the CLI reads; it mirrors the machine-readable
 * verdict file `docs/gates/E04-duty-verdicts.json` exactly (a
 * jeeves test pins the two together). The label follows PREREG.md:
 * `stable` only when the held-out run at the pinned digest met the
 * 90% exact-argv bar with 0 allow-list violations; otherwise
 * `experimental`, and the CLI prints a suggestion list instead of
 * executing (AC5b). The stable duty uses the STOCK model by pinned
 * GGUF sha256 digest with prompt-only behaviour — it never depends
 * on any fine-tuned artifact (AC6); the digest below is the
 * E04-S04 recorded tuple on the r141 GPU runtime.
 */
export const NL_COMMAND_MODEL_DIGEST =
  "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e" as const;

/** Pinned model file name for the digest above (never tag-only). */
export const NL_COMMAND_MODEL_FILE = "qwen2.5-1.5b-instruct-q4_k_m.gguf" as const;

/**
 * Runtime binding of the pinned digest (E04-S05 AC6, cap round 2):
 * the digest above is a claim about ONE served model file, so every
 * consumer that presents the NL-command duty must compare the
 * configured/served model tag against {@link NL_COMMAND_MODEL_FILE}
 * before using the pinned label or digest. The tag form served by
 * the recorded runtime is the file name without `.gguf` (as
 * recorded in the held-out run files); both forms are accepted,
 * nothing else.
 */
function pinnedTagForm(model: unknown): string | null {
  if (typeof model !== "string") return null;
  const trimmed = model.trim();
  if (trimmed.length === 0) return null;
  return trimmed.endsWith(".gguf") ? trimmed.slice(0, -5) : trimmed;
}

/** True iff `model` names the pinned NL-command model file (with or without `.gguf`). */
export function isPinnedNlCommandModel(model: unknown): boolean {
  return pinnedTagForm(model) === NL_COMMAND_MODEL_FILE.slice(0, -5);
}

/** Thrown when a caller requires the pinned model but names a different one. */
export class NlCommandModelMismatchError extends Error {
  constructor(model: unknown) {
    super(
      `jeeves model ${typeof model === "string" && model.length > 0 ? JSON.stringify(model) : "(unset)"} is not the pinned NL-command model file ${NL_COMMAND_MODEL_FILE} (sha256 ${NL_COMMAND_MODEL_DIGEST}); refusing to bind the pinned digest to a different model`,
    );
    this.name = "NlCommandModelMismatchError";
  }
}

/** Fail closed unless `model` is the pinned NL-command model. */
export function assertPinnedNlCommandModel(model: unknown): void {
  if (!isPinnedNlCommandModel(model)) throw new NlCommandModelMismatchError(model);
}

/**
 * Duty label as bound to a concrete configured model: the pinned
 * verdict label applies ONLY on the pinned model; any other model
 * downgrades to `experimental` (never upgraded). A future stable
 * promotion therefore cannot silently label another model's output
 * with the stable duty.
 */
export function nlCommandDutyLabelForModel(model: unknown): NlCommandDutyLabel {
  return isPinnedNlCommandModel(model) ? NL_COMMAND_DUTY.label : "experimental";
}

export type NlCommandDutyLabel = "stable" | "experimental";

export interface NlCommandDutyVerdict {
  label: NlCommandDutyLabel;
  /** Gate doc recording the held-out evidence. */
  evidence: string;
  heldOut: { correct: number; total: 20; bar: 0.9 };
}

/**
 * Duty verdict for the NL->command (stable-duty candidate) routing.
 * Updated in the same commit as `docs/gates/E04-duty-verdicts.json`
 * and the held-out run file; the test suite fails if they diverge.
 */
export const NL_COMMAND_DUTY: NlCommandDutyVerdict = {
  // Held-out evidence (docs/gates/M3-jeeves-nl-command.md): the
  // frozen-prompt configuration scored 15/20 and the single
  // PREREG narrowed re-run scored 8/20 — both below the 0.9 bar,
  // so the duty ships experimental per PREREG AC5b.
  label: "experimental",
  evidence: "docs/gates/M3-jeeves-nl-command.md",
  heldOut: { correct: 15, total: 20, bar: 0.9 },
};

export const NL_COMMAND_DUTY_LABEL: NlCommandDutyLabel = NL_COMMAND_DUTY.label;

/** Suggestion list printed instead of executing when experimental (AC5b). */
export const NL_COMMAND_SUGGESTIONS: readonly string[] = [
  "try: skott check <file.skott>",
  "try: skott build <file.skott>",
  "try: skott doctor",
  "try: skott lookup <symbol>",
];
