<script lang="ts">
  import { onMount } from 'svelte';

  let glCanvas = $state<HTMLCanvasElement | null>(null);
  let haloCanvas = $state<HTMLCanvasElement | null>(null);
  let fxCanvas = $state<HTMLCanvasElement | null>(null);
  let stillImg = $state<HTMLImageElement | null>(null);

  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  function scrollProgress() {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    return max > 0 ? clamp01(window.scrollY / max) : 0;
  }
  const baseUrl = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
  function stillFor(p: number) {
    return `${baseUrl}stills/still-L` + String(Math.round(clamp01(p) * 8)).padStart(2, '0') + '.jpg';
  }

  onMount(() => {
    let cancelled = false;
    let raf = 0;
    let lastStill = '';
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // No illustration assets: the stage is the live shader (or its captured
    // stills before the first frame / with WebGL2 off) under the glass UI.
    async function start() {
      let stage: any = null;
      if (!reduced && glCanvas && fxCanvas && haloCanvas) {
        try {
          const mod = await import('../lib/blackhole/stage.js');
          stage = mod.initStage({ canvas: glCanvas, fx: fxCanvas, halo: haloCanvas, still: stillImg });
          if (stage && !stage.ok) document.body.dataset.stageMode = 'still';
        } catch { document.body.dataset.stageMode = 'still'; }
      } else {
        document.body.dataset.stageMode = 'still';
        stillImg?.classList.add('on');
      }
      const tick = () => {
        if (cancelled) return;
        raf = requestAnimationFrame(tick);
        const p = scrollProgress();
        if (document.body.dataset.stageMode === 'still') {
          // still fallback: no live sample available — deepen the glass base
          // with scroll depth (later chapters sit nearer the bright disc)
          document.documentElement.style.setProperty('--glass-alpha', (0.64 + 0.3 * p).toFixed(3));
        }
        if (document.body.dataset.stageMode === 'still' && stillImg) {
          const src = stillFor(p);
          if (src !== lastStill) { lastStill = src; stillImg.src = src; stillImg.classList.add('on'); }
        }
      };
      raf = requestAnimationFrame(tick);
    }
    void start();
    return () => { cancelled = true; cancelAnimationFrame(raf); };
  });
</script>

<div id="stageWrap" aria-hidden="true">
  <img id="still" bind:this={stillImg} src={stillFor(0)} alt="" />
  <canvas id="gl" bind:this={glCanvas}></canvas>
  <canvas id="halo" bind:this={haloCanvas} width="320" height="180"></canvas>
  <canvas id="fx" bind:this={fxCanvas}></canvas>
</div>
<div id="vig" aria-hidden="true"></div>
<div id="grain" aria-hidden="true"></div>
