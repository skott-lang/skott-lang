// E06-S04: shared proof-tick data + hast builders.
//
// One tick contract for all three render paths — the Astro ProofTick
// button, the rehype transform for `skott bake=<id>` fences, and the
// delegated ProofTicks island, which reads only `data-tick` elements
// and their `data-*` attributes. The wording constant is the exact
// AC1 phrase; every tick's popover and no-JS list carry it verbatim.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const CHECKED_WORDING = "checked by Rattle on the generated .rt";

// Design-spec §6.3 ProofTick recipes (proved: border-focus, check
// glyph; failed: dashed border, circle-x). `motion-reduce:animate-none`
// keeps the tick-pop sequence off under reduced motion (AC4).
export const PROVED_TICK_CLASS =
  "relative inline-flex h-11 items-center justify-center gap-1.5 rounded-[calc(var(--radius-md)-.25rem)] border border-focus bg-fill-rest px-1.5 font-sans text-caption text-focus transition-colors duration-150 after:absolute after:-inset-x-2.5 after:-inset-y-1 hover:bg-fill-hover active:bg-fill-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus animate-tick-pop motion-reduce:animate-none sm:h-6 sm:px-2.5 sm:after:-inset-2.5";
/** Static (gallery) proved tick: the design-spec §6.3 recipe without hit-area/animation. */
export const PROVED_TICK_STATIC_CLASS =
  "inline-flex h-6 items-center gap-1.5 rounded-full border border-focus bg-fill-rest px-1.5 font-sans text-caption text-focus sm:px-2.5";
export const FAILED_TICK_CLASS =
  "relative inline-flex h-6 items-center gap-1.5 rounded-full border border-dashed border-line-strong bg-fill-rest px-1.5 font-sans text-caption text-ink-100 sm:px-2.5";

/** Tick appear sequence (design-spec §3.5): first at 600ms, +250ms each. */
export function tickDelayMs(sequenceIndex) {
  return 600 + 250 * sequenceIndex;
}

/** Map 1-based proof tick lines to their tick records. */
export function ticksByLine(proof) {
  const out = new Map();
  for (const tick of proof?.ticks ?? []) out.set(tick.line, tick);
  return out;
}

/** Normalise a base to leading+trailing slash (same rule as SITE_BASE). */
export function normaliseBase(base) {
  const raw = String(base ?? "/").trim() || "/";
  const withLead = raw.startsWith("/") ? raw : `/${raw}`;
  return withLead.endsWith("/") ? withLead : `${withLead}/`;
}

/**
 * Popover data for one BakedProof: 7-char compiler rev, stamp date,
 * and the generated `.rt` URL under the site base (AC2). The `.rt`
 * file itself is served by `src/pages/proofs/[id].rt.ts`.
 */
export function proofPopoverData(proof, base = "/") {
  return {
    rev7: String(proof?.stamp?.compilerRev ?? "").slice(0, 7) || undefined,
    date: proof?.stamp?.date ?? undefined,
    rtHref: proof?.id ? `${normaliseBase(base)}proofs/${proof.id}.rt` : undefined,
  };
}

/** The meta line under a proved tick (design-spec §6.3 ProofPopover). */
export function proofMetaLine({ rev7, date } = {}) {
  const parts = [CHECKED_WORDING];
  if (rev7) parts.push(`proved with Rattle ${rev7}${date ? `, ${date}` : ""}`);
  return parts.join(" · ");
}

/** Read `proofs/<id>.json` under a project root; null when absent/unreadable (dev renders without ticks). */
export function readBakedProof(root, id) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id ?? "")) return null;
  const path = join(root, "proofs", `${id}.json`);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

const el = (tagName, className, children, extra = {}) => ({
  type: "element",
  tagName,
  properties: { className, ...extra },
  children,
});

const text = (value) => ({ type: "text", value });

/** Lucide `check` glyph as hast (ISC); aria-hidden, decorative next to the word. */
export function checkGlyphHast(size = 14) {
  return el(
    "svg",
    [],
    [el("path", [], [], { d: "M20 6 9 17l-5-5" })],
    {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2.5,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      ariaHidden: "true",
      focusable: "false",
    },
  );
}

/** Lucide `circle-x` glyph as hast (ISC). */
export function circleXGlyphHast(size = 14) {
  return el(
    "svg",
    [],
    [
      el("circle", [], [], { cx: 12, cy: 12, r: 10 }),
      el("path", [], [], { d: "m15 9-6 6" }),
      el("path", [], [], { d: "m9 9 6 6" }),
    ],
    {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.75,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      ariaHidden: "true",
      focusable: "false",
    },
  );
}

const tickWord = (word) =>
  el("span", ["max-sm:sr-only", "font-medium", "text-ink-100"], [text(word)]);

/**
 * Hast for one tick on a contract line. Proved ticks are real buttons
 * (`[data-tick]`, served by the one delegated ProofTicks island per
 * page) carrying statement/rev/date/rt data for the popover. Failed
 * ticks are non-interactive spans: a text label, no popover claim.
 */
export function tickHast(tick, pop = {}, sequenceIndex = 0) {
  const failed = tick?.status === "failed";
  const ariaLabel = failed
    ? `Failed: ${tick.statement ?? ""}`
    : `Proved: ${tick.statement ?? ""}`;
  if (failed) {
    return el("span", FAILED_TICK_CLASS.split(" "), [circleXGlyphHast(), tickWord("failed")], {
      ariaLabel,
    });
  }
  const props = {
    type: "button",
    dataTick: true,
    dataStatement: tick.statement ?? "",
    dataStatus: "proved",
    ariaLabel,
    style: `animation-delay:${tickDelayMs(sequenceIndex)}ms`,
  };
  if (pop.rev7) props.dataRev7 = pop.rev7;
  if (pop.date) props.dataDate = pop.date;
  if (pop.rtHref) props.dataRtHref = pop.rtHref;
  return el("button", PROVED_TICK_CLASS.split(" "), [checkGlyphHast(), tickWord("proved")], props);
}

/** One `<li>` of the JS-off static tick list (AC3). */
export function tickListItemHast(tick, pop = {}) {
  const meta = tick?.status === "failed" ? CHECKED_WORDING : proofMetaLine(pop);
  return el(
    "li",
    [
      "flex",
      "items-start",
      "gap-3",
      "rounded-sm",
      "border",
      "border-line",
      "bg-fill-rest",
      "p-4",
      "shadow-none-edge",
    ],
    [
      el("p", ["min-w-0", "flex-1", "font-mono", "text-small", "text-ink-100"], [
        text(`${tick?.status === "failed" ? "Failed" : "Proved"}: ${tick?.statement ?? ""}`),
        el("span", ["mt-1", "block", "font-sans", "text-caption", "text-ink-300"], [text(meta)]),
      ]),
    ],
  );
}

/** `<noscript><ul data-tick-list>` with one item per proof tick. */
export function tickListNoscriptHast(ticks, pop = {}) {
  return el(
    "noscript",
    [],
    [
      el(
        "ul",
        ["mt-4", "flex", "flex-col", "gap-3"],
        ticks.map((tick) => tickListItemHast(tick, pop)),
        { dataTickList: true },
      ),
    ],
  );
}
