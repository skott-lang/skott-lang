<script lang="ts">
  import MenuIcon from '../lib/icons/MenuIcon.svelte';
  import XIcon from '../lib/icons/XIcon.svelte';
  let open = $state(false);
  const links = [
    ['Home', '/'],
    ['Docs', '/docs/'],
    ['Benchmark', '/benchmark/'],
    ['Jeeves & MCP', '/#mcp'],
    ['Blog', 'https://github.com/skott-lang/skott/releases'],
    ['GitHub', 'https://github.com/skott-lang/skott'],
  ] as const;
  function toggle() { open = !open; }
  function onKey(e: KeyboardEvent) { if (e.key === 'Escape') open = false; }
</script>

<svelte:window onkeydown={onKey} />
<button type="button" class="icon-btn burger" aria-expanded={open} aria-label={open ? 'Close menu' : 'Open menu'} onclick={toggle}>
  {#if open}<XIcon size={20} strokeWidth={1.75} />{:else}<MenuIcon size={20} strokeWidth={1.75} />{/if}
</button>
<div id="sheet" class:open aria-hidden={!open}>
  <nav aria-label="Mobile">
    {#each links as [label, href], i (href)}
      <a style="--i:{i}" href={href} tabindex={open ? 0 : -1} onclick={() => (open = false)}>{label}</a>
    {/each}
  </nav>
</div>
