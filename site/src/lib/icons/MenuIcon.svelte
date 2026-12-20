<script lang="ts">
  // Inline Lucide `menu` SVG (ISC licence); replaces lucide-svelte.
  interface Props { size?: number; strokeWidth?: number }
  let { size = 24, strokeWidth = 2 }: Props = $props();
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={strokeWidth} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16" /><path d="M4 6h16" /><path d="M4 18h16" /></svg>
