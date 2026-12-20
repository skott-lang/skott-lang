<script lang="ts">
  /**
   * Interactive SegmentedControl core.
   * items: labels (+ optional disabled); mode `toggle` = aria-pressed group,
   * `tabs` = APG tablist (roving tabindex, arrows, Home/End);
   * selected: initial selected index; onChange: notified with the new index.
   */
  interface Item { label: string; disabled?: boolean }
  interface Props { items: Item[]; mode?: 'toggle' | 'tabs'; selected?: number; label?: string; onChange?: (index: number) => void }
  let { items, mode = 'toggle', selected = 0, label, onChange }: Props = $props();
  let sel = $state(selected);
  let focusIdx = $state(selected);
  function pick(i: number) {
    if (items[i]?.disabled) return;
    sel = i; focusIdx = i; onChange?.(i);
    // F-5 event contract: notify the page + toggle this control's tabpanels.
    window.dispatchEvent(new CustomEvent('seg-change', { detail: { label: label ?? '', index: i } }));
    if (mode === 'tabs') syncPanels(i);
  }
  function syncPanels(active: number) {
    document.querySelectorAll<HTMLElement>(`[role="tabpanel"][data-seg="${label ?? ''}"]`).forEach((p, pi) => { p.hidden = pi !== active; });
    // JS-off headings (stacked fallback) are redundant once tabs are live.
    document.querySelectorAll<HTMLElement>('[data-seg-heading]').forEach((h) => { h.hidden = true; });
  }
  $effect(() => { if (mode === 'tabs') syncPanels(sel); });
  function onKey(e: KeyboardEvent, i: number) {
    if (mode !== 'tabs') return;
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (i + 1) % items.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next === null) return;
    e.preventDefault();
    while (items[next]?.disabled) next = (next + 1) % items.length;
    pick(next);
    document.getElementById(`seg-${label ?? 'x'}-${next}`)?.focus();
  }
  const itemCore =
    'inline-flex h-11 flex-none shrink-0 items-center justify-center whitespace-nowrap rounded-xs px-4 font-sans text-small font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:border disabled:border-dashed disabled:border-line disabled:bg-fill-rest disabled:text-ink-disabled focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus';
  const restCls = 'text-ink-100 hover:bg-fill-ghost active:bg-fill-active';
  const selCls = 'bg-bright text-bright-foreground hover:bg-bright-hover active:bg-bright-active';
</script>

<div class="inline-flex h-13 w-full max-w-full items-center gap-1 overflow-x-auto overflow-y-hidden rounded-sm border border-line bg-fill-rest p-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:w-auto" role={mode === 'tabs' ? 'tablist' : 'group'} aria-label={label}>
  {#each items as item, i (item.label)}
    {#if mode === 'tabs'}
      <button type="button" id={`seg-${label ?? 'x'}-${i}`} role="tab" aria-selected={sel === i} aria-controls={`seg-panel-${label ?? 'x'}-${i}`} tabindex={sel === i ? 0 : -1} disabled={item.disabled} data-selected={sel === i || undefined} class={`${itemCore} ${sel === i ? selCls : restCls}`} onclick={() => pick(i)} onkeydown={(e) => onKey(e, i)}>{item.label}</button>
    {:else}
      <button type="button" aria-pressed={sel === i} disabled={item.disabled} data-selected={sel === i || undefined} class={`${itemCore} ${sel === i ? selCls : restCls}`} onclick={() => pick(i)}>{item.label}</button>
    {/if}
  {/each}
</div>
