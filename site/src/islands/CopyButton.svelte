<script lang="ts">
  import CopyIcon from '../lib/icons/CopyIcon.svelte';
  import CheckIcon from '../lib/icons/CheckIcon.svelte';
  interface Props { text: string; label?: string; class?: string }
  let { text, label = 'Copy', class: cls = 'copy-btn' }: Props = $props();
  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function onClick() {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* noop */ }
      ta.remove();
    }
    copied = true;
    const live = document.getElementById('live');
    if (live) live.textContent = 'Copied: ' + text;
    clearTimeout(timer);
    timer = setTimeout(() => (copied = false), 1600);
  }
</script>

<button type="button" class={cls} data-copy={text} onclick={onClick}>
  {#if copied}<CheckIcon size={14} strokeWidth={2.5} />Copied{:else}<CopyIcon size={14} strokeWidth={1.75} />{label}{/if}
</button>
