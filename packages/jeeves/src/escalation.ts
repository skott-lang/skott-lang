/**
 * Escalation preview helpers (E04-S07 AC1/AC1b).
 *
 * The token figure in an escalation preview is an ESTIMATE:
 * characters / 4 of the exact payload that would be sent, because
 * no local tokenizer exists for the cloud model. Every preview
 * line says so (`estimate, chars/4`) and stays on one line.
 */
import type { Decision } from "@skott-lang/protocol";

export type EscalateDecision = Extract<Decision, { kind: "escalate" }>;

/** Estimated tokens for a payload: ceil(characters / 4); non-strings and empty text estimate 0. */
export function estimateTokensChars4(text: string): number {
  if (typeof text !== "string" || text.length === 0) return 0;
  return Math.ceil(text.length / 4);
}

function oneLine(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function snippetOf(payload: string): string {
  const flat = oneLine(payload);
  return flat.length > 80 ? `${flat.slice(0, 77)}...` : flat;
}

/**
 * The one-line escalation preview (AC1): what is sent (a snippet of
 * the payload), to which provider (and its model snapshot id), and
 * the estimated tokens labelled `estimate`. Nothing is sent by
 * this function; the loop gates sending on --yes / per-project
 * allow / TTY confirmation.
 */
export function escalationPreviewLine(input: {
  decision: EscalateDecision;
  payload: string;
  provider: string;
  modelSnapshotId: string;
}): string {
  const estimate = estimateTokensChars4(input.payload);
  const provider = oneLine(input.provider).length > 0 ? oneLine(input.provider) : "unconfigured";
  const snapshot =
    oneLine(input.modelSnapshotId).length > 0 ? oneLine(input.modelSnapshotId) : "unconfigured";
  return `escalate preview: ${input.decision.reason} — send "${snippetOf(input.payload)}" to ${provider} (${snapshot}) · ~${estimate} tokens (estimate, chars/4); nothing sent without --yes or a per-project allow`;
}
