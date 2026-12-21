import { z } from "zod";
import type { BenchManifest } from "./index.ts";

/**
 * Benchmark model configuration (E05-S04 AC5/AC6/AC7). The manifest
 * names exactly 3 models chosen by the user, each a dated snapshot
 * id (never an alias such as `latest`), with its sampling
 * temperature, `top_p`, reasoning/thinking budget and the NAME of
 * the env var holding its API key. "seed" in a run means an
 * independent repetition index: providers expose no sampling seed,
 * so the index is the only honest meaning (recorded per run).
 *
 * This module owns the dated-snapshot rule and the AC7 startup
 * guard. It deliberately defines no provider interface: the harness
 * consumes the single `LlmProvider` from the E04 escalation story
 * (re-exported by `@skott-lang/jeeves`, typed in protocol).
 */

/**
 * A dated snapshot id: a non-empty stem plus a `-YYYY-MM-DD` or
 * `-YYYYMMDD` suffix naming a real calendar date. Aliases
 * (`latest`, `stable`, bare family names with no date) and any id
 * containing a `latest`/`current`/`stable` token fail.
 */
export const DatedSnapshotIdSchema = z
  .string()
  .min(1)
  .refine((id) => !/(^|[-_.])(latest|current|stable|default)([-_.]|$)/i.test(id), {
    message: "model id is an alias (latest/current/stable/default), not a dated snapshot",
  })
  .refine(
    (id) => {
      const m = /-(\d{4})-(\d{2})-(\d{2})$/.exec(id) ?? /-(\d{4})(\d{2})(\d{2})$/.exec(id);
      if (m === null) return false;
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      if (month < 1 || month > 12 || day < 1 || day > 31) return false;
      const date = new Date(Date.UTC(year, month - 1, day));
      return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
      );
    },
    { message: "model id must end with a dated snapshot suffix (-YYYY-MM-DD or -YYYYMMDD)" },
  );
export type DatedSnapshotId = z.infer<typeof DatedSnapshotIdSchema>;

/** True iff `value` is a dated snapshot id per {@link DatedSnapshotIdSchema}. */
export function isDatedSnapshotId(value: unknown): value is DatedSnapshotId {
  return DatedSnapshotIdSchema.safeParse(value).success;
}

const envVarNameSchema = z
  .string()
  .min(1)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "apiKeyEnv must be an env-var NAME");

/**
 * One benchmark model row in `bench/manifest.json`. Every field is
 * required (AC5): a manifest missing temperature, top_p, the
 * reasoning budget key or the key env-var name does not parse.
 * `reasoningBudgetTokens: null` means "provider-fixed; recorded per
 * model at its first live call" — the key must still be present.
 * `placeholder: true` marks the committed rows until the user
 * chooses the 3 dated snapshots; the AC7 guard refuses them.
 * `topP` and `reasoningBudgetTokens` are carried on the shared
 * `LlmProvider` request (protocol `LlmCompletionRequest`) and sent
 * by the jeeves HTTP provider; the first-call record marks them
 * sent only when the provider echoes them back.
 */
export const BenchModelConfigSchema = z.strictObject({
  modelId: DatedSnapshotIdSchema,
  /** Provider display name (e.g. what the jeeves provider reports as `provider`). */
  provider: z.string().min(1),
  /** NAME of the env var holding this provider's API key; never the key. */
  apiKeyEnv: envVarNameSchema,
  temperature: z.number().min(0).max(2),
  topP: z
    .number()
    .positive()
    .max(1)
    .refine((v) => v > 0, { message: "topP must be in (0, 1]" }),
  reasoningBudgetTokens: z.number().int().positive().nullable(),
  /** True only for the committed placeholder rows the AC7 guard refuses. */
  placeholder: z.boolean(),
});
export type BenchModelConfig = z.infer<typeof BenchModelConfigSchema>;

/** Exactly 3 distinct dated model snapshots (AC5/AC7). */
export const BenchModelsSchema = z
  .array(BenchModelConfigSchema)
  .length(3)
  .superRefine((models, ctx) => {
    const seen = new Set<string>();
    models.forEach((model, i) => {
      if (seen.has(model.modelId)) {
        ctx.addIssue({
          code: "custom",
          path: [i, "modelId"],
          message: `duplicate model snapshot ${model.modelId}`,
        });
      }
      seen.add(model.modelId);
    });
  });
export type BenchModels = z.infer<typeof BenchModelsSchema>;

/** "seed" means an independent repetition index (AC5). */
export const SEED_MEANING = "independent-repetition-index" as const;

/**
 * Startup refusal (AC7): the harness refuses to run — exit code 3,
 * the environment-missing code — naming every reason it found.
 * Carries the exit code so the `skott bench run` command (E05-S11)
 * maps it without re-deriving it.
 */
export class HarnessRefusal extends Error {
  readonly exitCode: 3;
  readonly reasons: readonly string[];
  constructor(reasons: readonly string[]) {
    super(`harness refused to run: ${reasons.join("; ")}`);
    this.name = "HarnessRefusal";
    this.exitCode = 3;
    this.reasons = reasons;
  }
}

export interface HarnessGuardInput {
  models: readonly BenchModelConfig[];
  perRunCapUsd: number;
  /** When present (always on a real manifest), must equal {@link SEED_MEANING}. */
  seedMeaning?: string;
}

/**
 * AC7 guard: refuse unless the manifest names 3 user-chosen dated
 * snapshots (no placeholder rows, no aliases — re-validated here
 * even for plain parsed JSON, so a hand-edited manifest cannot
 * sneak an alias past the schema) and every configured key env var
 * is set (non-empty) in `env`. Collects ALL reasons, then throws
 * one {@link HarnessRefusal} (exit 3) naming each.
 */
export function assertHarnessRunnable(
  manifest: HarnessGuardInput,
  env: Record<string, string | undefined>,
): void {
  const reasons: string[] = [];
  const models: readonly BenchModelConfig[] = Array.isArray(manifest.models) ? manifest.models : [];
  if (!Array.isArray(manifest.models) || models.length !== 3) {
    reasons.push(
      `manifest must name exactly 3 dated model snapshots, found ${
        Array.isArray(manifest.models) ? models.length : "none"
      }`,
    );
  }
  if (manifest.seedMeaning !== undefined && manifest.seedMeaning !== SEED_MEANING) {
    reasons.push(
      `manifest seedMeaning must be ${JSON.stringify(SEED_MEANING)} (seed = independent repetition index), got ${JSON.stringify(manifest.seedMeaning)}`,
    );
  }
  if (!Number.isFinite(manifest.perRunCapUsd) || manifest.perRunCapUsd <= 0) {
    reasons.push(
      `manifest perRunCapUsd must be a positive finite USD cap, got ${String(manifest.perRunCapUsd)}`,
    );
  }
  const seen = new Set<string>();
  models.forEach((model, index) => {
    const label = `models[${index}] (${typeof model?.modelId === "string" ? model.modelId : "?"})`;
    if (model === null || typeof model !== "object") {
      reasons.push(`${label}: model entry is not an object`);
      return;
    }
    if (model.placeholder === true) {
      reasons.push(
        `${label}: placeholder snapshot not chosen by the user; the user must choose 3 dated snapshots before any run`,
      );
    }
    if (!DatedSnapshotIdSchema.safeParse(model.modelId).success) {
      reasons.push(
        `${label}: model id is not a dated snapshot id (aliases such as "latest" are refused)`,
      );
    }
    if (typeof model.modelId === "string") {
      if (seen.has(model.modelId)) {
        reasons.push(`${label}: duplicate model snapshot in manifest`);
      }
      seen.add(model.modelId);
    }
    const keyName = model.apiKeyEnv;
    if (typeof keyName !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyName)) {
      reasons.push(`${label}: apiKeyEnv must name an env var, got ${JSON.stringify(keyName)}`);
    } else {
      const value = env[keyName];
      if (value === undefined || value.trim().length === 0) {
        reasons.push(`${label}: key env var ${keyName} is not set`);
      }
    }
    if (!Number.isFinite(model.temperature) || model.temperature < 0 || model.temperature > 2) {
      reasons.push(`${label}: temperature must be a finite number in [0, 2]`);
    }
    if (!Number.isFinite(model.topP) || model.topP <= 0 || model.topP > 1) {
      reasons.push(`${label}: topP must be in (0, 1]`);
    }
    const reasoning = (model as { reasoningBudgetTokens?: unknown }).reasoningBudgetTokens;
    if (
      reasoning !== null &&
      !(typeof reasoning === "number" && Number.isInteger(reasoning) && reasoning > 0)
    ) {
      reasons.push(
        `${label}: reasoningBudgetTokens must be null (provider-fixed) or a positive integer token budget, got ${JSON.stringify(reasoning)}`,
      );
    }
  });
  if (reasons.length > 0) {
    console.error("[bench.assertHarnessRunnable] refusing to run", reasons);
    throw new HarnessRefusal(reasons);
  }
}

/** The manifest row for `modelId`, or a named refusal (fail closed). */
export function findModel(
  manifest: Pick<BenchManifest, "models">,
  modelId: string,
): BenchModelConfig {
  const model = manifest.models.find((m) => m.modelId === modelId);
  if (model === undefined) {
    throw new HarnessRefusal([
      `model ${JSON.stringify(modelId)} is not one of the manifest's 3 dated snapshots`,
    ]);
  }
  return model;
}

/**
 * What the provider reports for one completed call, for the
 * per-model first-call record (AC5): provider-fixed temperature and
 * any snapshot drift are recorded, never silently normalised away.
 */
export interface FirstCallRecord {
  modelId: string;
  provider: string;
  reportedSnapshotId: string;
  temperatureConfigured: number;
  temperatureAccepted: number;
  temperatureMatchesManifest: boolean;
  topP: number;
  /** True only when the provider echoed the configured topP it was sent. */
  topPSent: boolean;
  reasoningBudgetTokens: number | null;
  /** True only when the provider echoed the configured reasoning budget it was sent. */
  reasoningSent: boolean;
  recordedAt: string;
}

/**
 * Build the per-model first-call record from a provider result.
 * A reported snapshot different from the manifest's dated id is a
 * refusal (exit 3): the run was priced and reported against a
 * model that did not answer. A different accepted temperature
 * (provider rejects/fixes it) is recorded, per AC5.
 */
export function recordFirstCallParameters(
  model: BenchModelConfig,
  provider: string,
  result: {
    modelSnapshotId: string;
    temperature: number;
    topP?: number | undefined;
    reasoningBudgetTokens?: number | null | undefined;
  },
  nowIso: string,
): FirstCallRecord {
  if (result.modelSnapshotId !== model.modelId) {
    console.error(
      "[bench.recordFirstCallParameters] provider snapshot mismatch",
      model.modelId,
      result.modelSnapshotId,
    );
    throw new HarnessRefusal([
      `provider reported snapshot ${JSON.stringify(result.modelSnapshotId)} but the manifest pins ${JSON.stringify(model.modelId)}; refusing to attribute the run`,
    ]);
  }
  if (!Number.isFinite(result.temperature) || result.temperature < 0 || result.temperature > 2) {
    throw new HarnessRefusal([
      `provider reported an invalid temperature ${String(result.temperature)} for ${model.modelId}`,
    ]);
  }
  return {
    modelId: model.modelId,
    provider,
    reportedSnapshotId: result.modelSnapshotId,
    temperatureConfigured: model.temperature,
    temperatureAccepted: result.temperature,
    temperatureMatchesManifest: result.temperature === model.temperature,
    topP: model.topP,
    topPSent: result.topP !== undefined && result.topP === model.topP,
    reasoningBudgetTokens: model.reasoningBudgetTokens,
    reasoningSent:
      model.reasoningBudgetTokens !== null &&
      result.reasoningBudgetTokens === model.reasoningBudgetTokens,
    recordedAt: nowIso,
  };
}
