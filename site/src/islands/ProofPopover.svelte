<script lang="ts">
  import CheckIcon from '../lib/icons/CheckIcon.svelte';
  /**
   * statement: the contract text; ariaLabel: accessible name of the tick;
   * failed: renders the dashed failed tick with no claim; defaultOpen: gallery demo (in-flow until interacted).
   */
  interface Props { statement: string; ariaLabel: string; failed?: boolean; defaultOpen?: boolean }
  let { statement, ariaLabel, failed = false, defaultOpen = false }: Props = $props();
  let open = $state(defaultOpen);
  let interacted = $state(false);
  let pos = $state<{ left: number; top?: number; bottom?: number } | null>(null);
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let clickOpen = $state(false);
  let wrapEl = $state<HTMLSpanElement | null>(null);
  let btnEl = $state<HTMLButtonElement | null>(null);
  let popEl = $state<HTMLSpanElement | null>(null);

  function place() {
    if (!btnEl) return;
    const r = btnEl.getBoundingClientRect();
    const w = popEl?.offsetWidth ?? Math.min(340, window.innerWidth * 0.86);
    const cx = r.left + r.width / 2;
    const left = Math.max(12, Math.min(cx - w / 2, window.innerWidth - 12 - w));
    pos = r.top < 190
      ? { left, top: r.bottom + 10 }
      : { left, bottom: window.innerHeight - r.top + 10 };
  }
  function show() { clearTimeout(closeTimer); interacted = true; open = true; requestAnimationFrame(() => requestAnimationFrame(place)); }
  function hideSoon() { clearTimeout(closeTimer); closeTimer = setTimeout(() => (open = false), 150); }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) { open = false; clickOpen = false; btnEl?.focus(); }
  }
  function onDocClick(e: MouseEvent) {
    if (open && wrapEl && !wrapEl.contains(e.target as Node)) { open = false; clickOpen = false; }
  }
  function onResize() { if (interacted) place(); }
  // Portal: a glass ancestor's backdrop-filter is a containing block for fixed descendants,
  // so viewport coords only land correctly from a direct <body> child (floor F6).
  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy() { node.remove(); } };
  }
</script>

{#snippet tipContent()}
  <span class="block font-semibold">Proved: <code class="font-mono">{statement}</code> holds for every call.</span>
  <span class="mt-2 block text-caption text-ink-300">Checked by Rattle on the generated .rt · proved with Rattle 3f9a2c1, 2026-12-20</span>
  <a href="#proof-popover-spec" class="mt-2 inline-flex min-h-[44px] items-center text-ink-100 underline underline-offset-[3px] decoration-focus/45 transition-colors duration-150 hover:decoration-focus" onclick={(e) => e.stopPropagation()}>View generated .rt</a>
{/snippet}

<svelte:window onkeydown={onKey} onclick={onDocClick} onresize={onResize} onscroll={() => { if (interacted && open) requestAnimationFrame(place); }} />
<span class="relative inline-flex flex-col items-start" bind:this={wrapEl} onmouseenter={failed ? undefined : show} onmouseleave={failed ? undefined : hideSoon}>
  <button
    type="button" bind:this={btnEl} data-tick aria-label={ariaLabel} aria-expanded={failed ? undefined : open}
    class="relative inline-flex h-11 items-center justify-center gap-1.5 rounded-[calc(var(--radius-md)-.25rem)] border px-1.5 font-sans text-caption transition-colors duration-150 after:absolute after:-inset-x-2.5 after:-inset-y-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus sm:h-6 sm:px-2.5 sm:after:-inset-2.5 {failed ? 'border-dashed border-line-strong bg-fill-rest text-ink-100' : 'border-focus bg-fill-rest text-focus hover:bg-fill-hover active:bg-fill-active animate-tick-pop'}"
    onclick={(e) => { e.stopPropagation(); if (!failed) { interacted = true; if (!open) { open = true; clickOpen = true; requestAnimationFrame(place); } else if (clickOpen) { open = false; clickOpen = false; } else { clickOpen = true; requestAnimationFrame(place); } } }}
    onfocus={failed ? undefined : show} onblur={failed ? undefined : hideSoon}
  >
    <CheckIcon size={14} strokeWidth={2.5} />
    <span class="max-sm:sr-only font-medium text-ink-100">{failed ? 'failed' : 'proved'}</span>
  </button>
  {#if open && !failed}
    {#if interacted && pos}
      <span
        bind:this={popEl}
        use:portal
        role="tooltip"
        class="glass-popover animate-pop-in fixed z-popover block w-max max-w-[min(21.25rem,86vw)] rounded-md p-4 font-sans text-small text-ink-100"
        onmouseenter={() => clearTimeout(closeTimer)}
        onmouseleave={hideSoon}
        style={`left:${pos.left}px;${pos.top !== undefined ? `top:${pos.top}px;` : `bottom:${pos.bottom}px;`}`}
      >
        {@render tipContent()}
      </span>
    {:else}
      <span
        bind:this={popEl}
        role="tooltip"
        class="glass-popover relative mt-2 block w-max max-w-[min(21.25rem,86vw)] rounded-md p-4 font-sans text-small text-ink-100"
      >
        {@render tipContent()}
      </span>
    {/if}
  {/if}
</span>
