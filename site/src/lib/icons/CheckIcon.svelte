<script lang="ts">
  // Inline Lucide `check` SVG (ISC licence); replaces lucide-svelte.
  interface Props { size?: number; strokeWidth?: number }
  let { size = 24, strokeWidth = 2 }: Props = $props();
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={strokeWidth} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
