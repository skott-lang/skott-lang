<script lang="ts">
  /** Gallery motion-token replay: label + anim (Tailwind animate-* class); Replay re-mounts the tile. */
  interface Props { label: string; anim: string }
  let { label, anim }: Props = $props();
  let run = $state(0);
</script>

<div class="flex flex-col items-start gap-2">
  <button type="button" onclick={() => run++} class="inline-flex h-11 min-h-[44px] items-center rounded-sm border border-line-strong bg-fill-rest px-3 font-sans text-small font-semibold text-ink-100 transition-colors duration-150 hover:bg-fill-hover active:bg-fill-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">Replay {label}</button>
  {#key run}
    <span class={`inline-flex h-10 w-24 items-center justify-center rounded-sm border border-line bg-fill-rest font-mono text-caption text-ink-100 ${anim}`}>{label}</span>
  {/key}
</div>
