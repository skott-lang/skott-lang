<script lang="ts">
  import { onMount } from 'svelte';
  const items = [
    ['syntax', 'Syntax'],
    ['mcp', 'MCP'],
    ['jeeves-sec', 'Jeeves'],
    ['translate', 'Translate'],
    ['benchmark', 'Benchmark'],
    ['return', 'Install'],
  ] as const;
  let active = $state('');
  onMount(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const io = new IntersectionObserver(
      (es) => { for (const e of es) if (e.isIntersecting) active = e.target.id; },
      { rootMargin: '-42% 0px -50% 0px' },
    );
    for (const [id] of items) {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
    void reduced;
  });
  function go(id: string) {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(id)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  }
</script>

<nav id="rail" aria-label="Chapters">
  {#each items as [id, label] (id)}
    <button type="button" class:on={active === id} aria-label={label} aria-current={active === id ? 'true' : undefined} onclick={() => go(id)}>
      <span class="dot"></span><span class="rail-lab">{label}</span>
    </button>
  {/each}
</nav>
