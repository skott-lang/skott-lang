import type { Diagnostic } from "@skott-lang/protocol";
import { parseDiagnostics } from "./index.ts";
import { REV_PREFIX } from "./parsers/3237c149.ts";
import { ensureCompiler, type EnsureOptions, type EnsureResult } from "./ensure.ts";
import {
  buildSource,
  checkSources,
  type BuildResult,
  type CheckOptions,
  type CheckResult,
  type SourceInput,
} from "./check.ts";

/**
 * The `CompilerAdapter` interface (E02-S07 AC4). v1 ships exactly one
 * registration, `rattle-anthropic`, supporting only the pinned rev range
 * (rev prefix `3237c149`, full 40-hex). Unknown revs get no adapter.
 */
export interface CompilerAdapter {
  id: string;
  supports(rev: string): boolean;
  ensure(pin: unknown, opts?: EnsureOptions): Promise<EnsureResult>;
  check(
    sources: readonly SourceInput[],
    opts: CheckOptions & { mode?: "both" | "unproved" | "proved" },
  ): Promise<CheckResult>;
  build(source: SourceInput, opts: CheckOptions): Promise<BuildResult>;
  parseDiagnostics(rev: string, text: string): Diagnostic[];
}

export const SUPPORTED_REV_PREFIX = REV_PREFIX;

export function supportsPinnedRev(rev: string): boolean {
  return /^[0-9a-f]{40}$/.test(rev) && rev.startsWith(REV_PREFIX);
}

/** The one v1 adapter registration. Its `parseDiagnostics` reuses the E01-S06 per-rev parser. */
export const rattleAnthropicAdapter: CompilerAdapter = {
  id: "rattle-anthropic",
  supports: supportsPinnedRev,
  ensure: (pin, opts) => ensureCompiler(pin, opts ?? {}),
  check: (sources, opts) => {
    if (!supportsPinnedRev(opts.rev)) {
      throw new Error(`rattle-anthropic: unsupported compiler rev ${opts.rev}`);
    }
    return checkSources(sources, opts);
  },
  build: (source, opts) => {
    if (!supportsPinnedRev(opts.rev)) {
      throw new Error(`rattle-anthropic: unsupported compiler rev ${opts.rev}`);
    }
    return buildSource(source, opts);
  },
  parseDiagnostics: (rev, text) => parseDiagnostics(rev, text),
};

const REGISTRY = new Map<string, CompilerAdapter>([
  [rattleAnthropicAdapter.id, rattleAnthropicAdapter],
]);

export function registerCompilerAdapter(adapter: CompilerAdapter): void {
  REGISTRY.set(adapter.id, adapter);
}

export function getCompilerAdapter(id: string): CompilerAdapter | undefined {
  return REGISTRY.get(id);
}

export function registeredCompilerAdapters(): readonly CompilerAdapter[] {
  return [...REGISTRY.values()];
}

/** First registered adapter supporting `rev`, or null (unknown rev: raw pass-through only). */
export function compilerAdapterForRev(rev: string): CompilerAdapter | null {
  for (const adapter of REGISTRY.values()) {
    if (adapter.supports(rev)) return adapter;
  }
  return null;
}
