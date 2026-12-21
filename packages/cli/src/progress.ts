/**
 * In-progress heartbeat for long compiler invocations (E02-S08 AC5):
 * while `skott check/build` waits on the compiler, a progress line
 * lands on stderr at least every 30 s so a multi-hour first build
 * never looks hung. The timer is injectable — tests fire the tick
 * callback by hand and never wait 30 s of wall clock.
 */
export const PROGRESS_INTERVAL_MS = 30_000 as const;

export interface ProgressTimerSeams {
  /** Schedule `fn` every `ms`; returns the cancel function. */
  every: (ms: number, fn: () => void) => () => void;
  /** Millisecond clock (default `Date.now`). */
  now?: () => number;
}

export interface ProgressReporter {
  /** Emit one progress line immediately (also called by the timer). */
  tick: () => void;
  /** Cancel the timer. Idempotent; safe to call twice. */
  stop: () => void;
}

export function startProgressReporter(args: {
  label: string;
  writeErr: (text: string) => void;
  intervalMs?: number;
  seams?: ProgressTimerSeams;
}): ProgressReporter {
  const intervalMs = args.intervalMs ?? PROGRESS_INTERVAL_MS;
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new RangeError(`progress interval must be a positive integer ms, got ${intervalMs}`);
  }
  const now = args.seams?.now ?? (() => Date.now());
  const startedAt = now();
  let stopped = false;
  const tick = (): void => {
    if (stopped) return;
    const elapsedSec = Math.max(0, Math.round((now() - startedAt) / 1000));
    args.writeErr(`progress: ${args.label} in progress (${elapsedSec}s elapsed)`);
  };
  const every =
    args.seams?.every ??
    ((ms: number, fn: () => void) => {
      const timer = setInterval(fn, ms);
      timer.unref?.();
      return () => clearInterval(timer);
    });
  const cancel = every(intervalMs, tick);
  return {
    tick,
    stop: () => {
      if (stopped) return;
      stopped = true;
      cancel();
    },
  };
}
