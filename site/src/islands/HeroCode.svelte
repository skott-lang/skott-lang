<script lang="ts">
  import { onMount } from 'svelte';
  import CheckIcon from '../lib/icons/CheckIcon.svelte';
  interface Tick { line: number; proof: string; label: string }
  interface Props { lines: string[]; ticks?: Tick[] }
  let { lines, ticks = [] }: Props = $props();
  let openProof = $state('');
  let visible = $state(false);
  onMount(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { visible = true; return; }
    const timers = ticks.map((_, i) => setTimeout(() => (visible = true), 600 + i * 250));
    return () => timers.forEach(clearTimeout);
  });
  const seg = (html: string) => html;
  void seg;
</script>

<div class="codewrap" class:ticks-in={visible}>
  <div class="code" role="group" aria-label="Skott example with proved contracts">
    {#each lines as line, i (i)}
      <span class="codeline">{@html line}{#each ticks.filter(t => t.line === i) as t (t.line)}
        <button type="button" class="tick" class:in={visible} aria-label={t.label}
          onmouseenter={() => (openProof = t.proof)} onfocus={() => (openProof = t.proof)}
          onclick={(e) => { e.stopPropagation(); openProof = openProof === t.proof ? '' : t.proof; }}>
          <CheckIcon size={16} strokeWidth={2.5} />
        </button>{/each}</span>
    {/each}
  </div>
  {#if openProof}
    <div class="pop open" role="tooltip" style="right:0;top:auto;bottom:calc(100% + 10px)"><span class="proved">Proved:</span> {openProof}<span class="foot">Checked by Rattle on the generated .rt · stamped 2026-12-20</span></div>
  {/if}
</div>
