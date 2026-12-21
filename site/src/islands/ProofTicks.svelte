<script lang="ts">
  /**
   * E06-S04 AC2/AC5/AC6: ONE delegated island per page (client:idle)
   * serving every server-rendered `[data-tick]` button. Own clamp/flip
   * positioning (no library), WCAG 1.4.13: Esc dismisses and returns
   * focus to the tick, the popover is hoverable (150ms close grace)
   * and persistent while focus stays inside. Renders nothing until a
   * tick is hovered, focused or tapped.
   */
  interface TickData {
    el: HTMLElement;
    statement: string;
    rev7?: string;
    date?: string;
    rtHref?: string;
  }

  let current = $state<TickData | null>(null);
  let pos = $state<{ left: number; top: number } | null>(null);
  let placed = $state(false);
  let pinned = $state(false);
  let popEl = $state<HTMLElement | null>(null);
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  // One-shot: the tick whose Esc focus-return must not reopen via focusin.
  let suppressFocusFor: HTMLElement | null = null;
  let flipped = $state(false);

  const POPOVER_ID = "proof-popover";
  const CLOSE_GRACE_MS = 150;
  const GAP_PX = 10;

  function portal(node: HTMLElement) {
    // A glass ancestor's backdrop-filter is a containing block for fixed
    // descendants, so viewport coordinates only land correctly from a
    // direct <body> child (frontend-craft F6).
    document.body.appendChild(node);
    return {
      destroy() {
        node.remove();
      },
    };
  }

  function place() {
    if (!current || !popEl) return;
    const r = current.el.getBoundingClientRect();
    const w = popEl.offsetWidth;
    const h = popEl.offsetHeight;
    const left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - 12 - w));
    let top = r.top - GAP_PX - h; // placement: top
    flipped = top < 12;
    if (flipped) top = r.bottom + GAP_PX; // flip below when no room above
    top = Math.max(12, Math.min(top, window.innerHeight - 12 - h));
    pos = { left, top };
    placed = true;
  }

  function clearGrace() {
    clearTimeout(closeTimer);
  }

  function scheduleClose() {
    if (pinned) return;
    clearGrace();
    closeTimer = setTimeout(close, CLOSE_GRACE_MS);
  }

  function close() {
    clearGrace();
    current?.el.removeAttribute("aria-describedby");
    current = null;
    pinned = false;
    pos = null;
    placed = false;
  }

  function open(el: HTMLElement, pin = false) {
    clearGrace();
    if (current && current.el !== el) current.el.removeAttribute("aria-describedby");
    const d = el.dataset;
    current = {
      el,
      statement: d.statement ?? "",
      rev7: d.rev7 || undefined,
      date: d.date || undefined,
      rtHref: d.rtHref || undefined,
    };
    pinned = pin;
    pos = null;
    placed = false;
    el.setAttribute("aria-describedby", POPOVER_ID);
    requestAnimationFrame(() => requestAnimationFrame(place));
  }

  function tickFrom(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    return target.closest<HTMLElement>("[data-tick]");
  }

  function inPopover(target: EventTarget | null): boolean {
    return target instanceof Element && !!target.closest("[data-proof-popover]");
  }

  function onMouseOver(e: MouseEvent) {
    const tick = tickFrom(e.target);
    if (tick) {
      suppressFocusFor = null;
      if (!current || current.el !== tick) open(tick);
      else clearGrace();
      return;
    }
    if (inPopover(e.target)) clearGrace();
  }

  function onMouseOut(e: MouseEvent) {
    const related = e.relatedTarget;
    if (related instanceof Node) {
      const tick = tickFrom(e.target);
      if (tick && tick.contains(related)) return;
      if (inPopover(e.target) && (e.target as Element).closest("[data-proof-popover]")?.contains(related)) return;
    }
    if (tickFrom(e.target) || inPopover(e.target)) scheduleClose();
  }

  function onFocusIn(e: FocusEvent) {
    const tick = tickFrom(e.target);
    if (tick) {
      if (suppressFocusFor === tick) {
        suppressFocusFor = null;
        return;
      }
      open(tick);
      return;
    }
    if (inPopover(e.target)) clearGrace();
  }

  function onFocusOut(e: FocusEvent) {
    const related = e.relatedTarget;
    if (related instanceof Node && current) {
      if (current.el.contains(related) || inPopover(related)) return;
    }
    if (tickFrom(e.target) || inPopover(e.target)) scheduleClose();
  }

  function onClick(e: MouseEvent) {
    const tick = tickFrom(e.target);
    if (tick) {
      const same = current?.el === tick;
      if (same && pinned) close();
      else open(tick, true);
      return;
    }
    if (!inPopover(e.target)) close();
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "Escape" || !current) return;
    const el = current.el;
    suppressFocusFor = el;
    close();
    el.focus();
    // If the tick was already focused, no focusin fires to consume the
    // flag — drop it on the next microtask so later genuine focus opens.
    queueMicrotask(() => {
      if (suppressFocusFor === el) suppressFocusFor = null;
    });
  }

  function onReposition() {
    if (current) requestAnimationFrame(place);
  }

  $effect(() => {
    const opts: AddEventListenerOptions = { passive: true };
    document.addEventListener("mouseover", onMouseOver, opts);
    document.addEventListener("mouseout", onMouseOut, opts);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onReposition, opts);
    window.addEventListener("scroll", onReposition, { ...opts, capture: true });
    return () => {
      document.removeEventListener("mouseover", onMouseOver);
      document.removeEventListener("mouseout", onMouseOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onReposition, { capture: true });
      clearGrace();
    };
  });
</script>

{#if current}
  <span
    bind:this={popEl}
    use:portal
    data-proof-popover
    role="tooltip"
    id={POPOVER_ID}
    class="glass-popover animate-pop-in fixed z-popover block w-max max-w-[min(21.25rem,86vw)] rounded-md p-4 font-sans text-small text-ink-100"
    style={pos
      ? `left:${pos.left}px;top:${pos.top}px;${placed ? "" : "visibility:hidden;"}`
      : "left:12px;top:12px;visibility:hidden;"}
  >
    <span class="block font-semibold"
      >Proved: <code class="font-mono">{current.statement}</code> holds for every call.</span
    >
    <span class="mt-2 block text-caption text-ink-300"
      >checked by Rattle on the generated .rt{#if current.rev7}
        · proved with Rattle {current.rev7}{#if current.date}, {current.date}{/if}{/if}</span
    >
    {#if current.rtHref}
      <a
        href={current.rtHref}
        class="mt-1 inline-flex min-h-11 items-center text-small text-ink-100 underline underline-offset-[3px] decoration-focus/45 transition-colors duration-150 hover:decoration-focus focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >View generated .rt</a
      >
    {/if}
    <!-- Hover bridge over the 10px tick<->popover gap (WCAG 1.4.13 hoverable):
         a pointer resting in the gap stays on the popover instead of losing
         it when the 150ms close grace elapses. -->
    <span aria-hidden="true" class="absolute inset-x-0 block h-2.5 {flipped ? '-top-2.5' : 'top-full'}"></span>
  </span>
{/if}
