<script lang="ts">
  import CopyIcon from '../lib/icons/CopyIcon.svelte';
  import CheckIcon from '../lib/icons/CheckIcon.svelte';
  /**
   * text: the exact string copied; label: resting label;
   * class: legacy pages pass through (default `copy-btn`);
   * size: `legacy` (existing pages) | `header` (44px code header) | `inline` (CommandLine).
   */
  interface Props { text: string; label?: string; class?: string; size?: 'legacy' | 'header' | 'inline' }
  let { text, label = 'Copy', class: cls, size = 'legacy' }: Props = $props();
  let copied = $state(false);
  let failed = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const dsClass =
    size === 'header'
      ? 'relative inline-flex h-11 min-w-[9rem] items-center justify-center gap-1.5 whitespace-nowrap rounded-[5px] border border-line-strong bg-fill-rest px-3 font-sans text-small font-semibold text-ink-100 transition-colors duration-150 hover:bg-fill-hover active:bg-fill-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-60'
      : size === 'inline'
        ? 'relative inline-flex min-h-[44px] min-w-[9rem] items-center justify-center gap-1.5 whitespace-nowrap rounded-xs border border-line-strong bg-fill-rest px-3 font-sans text-small font-semibold text-ink-100 transition-colors duration-150 hover:bg-fill-hover active:bg-fill-active focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-60'
        : null;
  async function onClick() {
    failed = false;
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
    }
    if (!ok) { failed = true; return; }
    copied = true;
    clearTimeout(timer);
    timer = setTimeout(() => (copied = false), 1600);
  }
</script>

<button type="button" class={dsClass ?? cls ?? 'copy-btn'} data-copy={text} onclick={onClick}>
  {#if copied}<CheckIcon size={14} strokeWidth={2.5} />Copied{:else}<CopyIcon size={14} strokeWidth={1.75} />{label}{/if}
</button>
<span class="sr-only" aria-live="polite">{#if copied}Copied: {text}{/if}</span>
{#if failed}<span class="font-sans text-small text-ink-100" role="status">Copy failed. Select the text and copy it manually.</span>{/if}
