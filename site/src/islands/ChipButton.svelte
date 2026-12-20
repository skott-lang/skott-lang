<script lang="ts">
  import CopyIcon from '../lib/icons/CopyIcon.svelte';
  import CheckIcon from '../lib/icons/CheckIcon.svelte';
  /** cmd: the subcommand; click copies `skott <cmd>` and swaps the label in the same box. */
  interface Props { cmd: string }
  let { cmd }: Props = $props();
  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function onClick() {
    const text = `skott ${cmd}`;
    try { await navigator.clipboard.writeText(text); copied = true; }
    catch { copied = false; }
    clearTimeout(timer);
    timer = setTimeout(() => (copied = false), 1600);
  }
</script>

<button type="button" data-copy={`skott ${cmd}`} onclick={onClick} class="relative inline-flex h-11 min-w-[7rem] items-center justify-center gap-1.5 rounded-full border border-line-strong bg-fill-rest px-4 font-mono text-small text-ink-100 transition-colors duration-150 hover:bg-fill-hover active:bg-fill-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus sm:h-9 sm:after:absolute sm:after:-inset-y-1 sm:after:inset-x-0">
  {#if copied}<CheckIcon size={14} strokeWidth={2.5} />Copied{:else}{cmd}{/if}
</button>
<span class="sr-only" aria-live="polite">{#if copied}Copied: skott {cmd}{/if}</span>
