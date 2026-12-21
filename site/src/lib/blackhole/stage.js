// @ts-nocheck — vendored Bruneton fork driver (see LICENSE.txt); typed boundary is BlackHoleStage.svelte props.
// stage.js — concept 10 "Event Horizon" live stage driver.
// Forks Bruneton's demo render path (js/blackhole.js); this module owns the
// page-driven camera (scroll keyframes §3 of specs/10-event-horizon-spec.md),
// damped scroll-following camera, adaptive DPR, halation + fx2d dust/streaks.
import { model, Bloom, TextureManager, ShaderManager } from './blackhole.js';

// Legal header for the bundled stage chunk (E06-S10 AC5): the minifier strips
// comments, so the /*! */ notice travels as an exported string and survives
// into dist/_astro/stage js verbatim.
export const BLACK_HOLE_SHADER_LEGAL_NOTICE = '/*! black_hole_shader — Copyright (c) 2020 Eric Bruneton. BSD-3-Clause. Full notice: vendor/black_hole_shader/LICENSE.txt */';

function tok(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function tokRgb(name) { const h = tok(name); const m = h.match(/^#([0-9a-f]{6})$/i); if (!m) return [255, 233, 210]; const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
const D2R = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeIO = t => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

// ---------- geodesic constants (demo updateCameraCoordinates formulas) ----------
function elFrom(r0, deltaRad, v) {
  const u0 = 1 / r0;
  const cot = 1 / Math.tan(deltaRad);
  const e2 = (1 - u0) / (1 - v * v);
  const l2 = (e2 - 1 + u0) / (u0 * u0 * (1 - u0 + cot * cot));
  const l = deltaRad === 0 ? 0 : (deltaRad > 0 ? 1 : -1) * Math.sqrt(Math.max(l2, 0));
  return { e: Math.sqrt(Math.max(e2, 0)), l };
}
const vCirc = r => Math.sqrt(1 / Math.max(2 * r - 2, 1e-6));

// ---------- orbit ladder keyframes (§8: continuous scroll-driven camera) ----------
// p, r, inclDeg, fovDeg, xe, T, xd, bl, holeX, holeY — r interpolates in log space.
const KEYS = [
  [0.00, 40, 3, 36, .55, 4200, .62, .40, .66, .36],
  [0.14, 24, 6, 55, .52, 4400, .64, .45, .40, .58],
  [0.32, 12, 10, 60, .50, 4600, .66, .50, .62, .55],
  [0.50, 6, 14, 60, .48, 4900, .70, .50, .38, .50],
  [0.68, 3, 18, 60, .46, 5200, .72, .55, .85, .45],
  [0.85, 2, 22, 52, .47, 5200, .72, .55, .50, .16],
  [1.00, 2, 22, 52, .47, 5200, .72, .55, .50, .16],
];
export function paramAt(globalP) {
  const p = clamp(globalP, 0, 1);
  let i = 0;
  while (i < KEYS.length - 2 && p > KEYS[i + 1][0]) i++;
  const A = KEYS[i], B = KEYS[i + 1];
  const t = clamp((p - A[0]) / Math.max(B[0] - A[0], 1e-6), 0, 1);
  const mobile = () => window.matchMedia('(max-width: 768px)').matches;
  const r = Math.exp(lerp(Math.log(A[1]), Math.log(B[1]), t));
  const P = {
    p, r, incl: lerp(A[2], B[2], t), fov: lerp(A[3], B[3], t),
    xe: lerp(A[4], B[4], t), T: lerp(A[5], B[5], t), xd: lerp(A[6], B[6], t), bl: lerp(A[7], B[7], t),
    hole: [lerp(A[8], B[8], t), lerp(A[9], B[9], t)],
  };
  if (mobile()) { P.hole = [0.5, r <= 3 ? 0.30 : 0.28]; P.fov = 70; }
  // round 3: clamp the final stretch so the stage stays a dark, rich disc
  // behind Install + footer instead of flooding near-white (end white-out).
  const endT = clamp((p - 0.80) / 0.20, 0, 1);
  const endS = endT * endT * (3 - 2 * endT);
  if (endS > 0) { P.xe -= 0.38 * endS; P.bl *= (1 - 0.5 * endS); P.xd *= (1 - 0.35 * endS); P.T = lerp(P.T, 4000, endS); }
  // orbital constants: speed ramps in over the first stretch (desk -> approach)
  const speedScale = clamp(p / 0.14, 0, 1);
  const { e, l } = elFrom(r, Math.PI / 2, clamp(speedScale * vCirc(r), 0, 0.99));
  P.e = e; P.l = l; P.dr = 0;
  P.phiRad = p * 3.4; // ~195 deg of orbit across the whole page
  P.vel = 0;
  return P;
}

// ---------- silent quantized-index setters (no notify -> no e/l recompute) ----------
function setIndex(q, idx) { q.index = clamp(Math.round(idx), 0, q.values.length - 1); }
function applyStaticParams(P) {
  // §7.3 grade lock: exposure x0.92; disc body 2400-3400K (spec T scaled 0.62);
  // density remapped to the demo's sane range (spec x_d 0.62 -> 0.010, visual:
  // at the literal 100*x^10=0.84 the disc blows to flat white — measured).
  setIndex(model.exposure, (P.xe + Math.log10(0.92) / 3) * 1000);
  setIndex(model.bloom, P.bl * 0.27 * 1000);
  const tempK = clamp(0.62 * P.T, 2400, 3400);
  setIndex(model.discTemperature, Math.log10(tempK / 1000) * 1000);
  const densVal = clamp(0.010 * (P.xd / 0.62) * clamp((P.r - 1.2) / 1.8, 0.35, 1), 0.002, 0.05); // ease density near disc (r<3 blowout, measured)
  setIndex(model.discDensity, Math.pow(densVal / 100, 0.1) * 1000);
  setIndex(model.orbitInclination, (P.incl / 180 + 0.5) * 1799);
  setIndex(model.cameraTarget, 1); // BLACK_HOLE: yaw offset computed by demo code
}
function setYawPitch(yawRad, pitchRad) {
  const y = ((yawRad % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  setIndex(model.cameraYaw, y / (2 * Math.PI) * 36000);
  setIndex(model.cameraPitch, (clamp(pitchRad, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01) / Math.PI + 0.5) * 18000);
}
function applyCamera(P, parYaw, parPitch) {
  model.state = 'PLAYING';
  model.e = P.e; model.l = P.l; model.r = Math.max(P.r, 1.05);
  model.drOverDtau = P.dr; model.phi = P.phiRad;
  const incl = P.incl * D2R;
  const ci = Math.cos(incl), si = Math.sin(incl);
  const cphi = Math.cos(P.phiRad), sphi = Math.sin(P.phiRad);
  model.worldTheta = Math.acos(clamp(cphi * si, -1, 1));
  model.worldPhi = Math.atan2(sphi, cphi * ci);
  model.fovY = P.fov * D2R;
  applyStaticParams(P);
  const aspect = Math.max(window.innerWidth / Math.max(window.innerHeight, 1), 0.05);
  const tanF = Math.tan(P.fov * D2R / 2);
  const hx = P.hole[0], hy = P.hole[1];
  const yawOff = Math.atan((2 * hx - 1) * tanF * aspect);
  const pitchOff = Math.atan((1 - 2 * hy) * tanF);
  setYawPitch(yawOff + parYaw, pitchOff + parPitch);
  model.updateCameraAndRocketLorentzTransforms();
  model.updateCameraAndRocketReferenceFrames();
  model.updateStarsMatrix();
}

function createQuad(gl) {
  const b = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, +1,-1, -1,+1, +1,+1]), gl.STATIC_DRAW);
  return b;
}

// fx2d: dust + velocity streaks + shot-0 tick beams. Drawn over the shader only.
function makeFx(ctx) {
  const W = () => ctx.canvas.width, H = () => ctx.canvas.height;
  const dust = Array.from({ length: 48 }, () => ({ x: Math.random(), y: Math.random(), z: 0.3 + Math.random() * 0.7, s: Math.random() * Math.PI * 2 }));
  return function drawFx(P, parX, parY, time) {
    const w = W(), h = H(); const c = ctx;
    c.clearRect(0, 0, w, h);
    const streakAmt = clamp((P.vel || 0) * 8, 0, 0.22); // §8: faint, short, capped
    c.save();
    for (const d of dust) {
      const drift = time * 0.004 * d.z;
      let x = (d.x + drift) % 1, y = d.y;
      x -= parX * 0.028 * d.z; y -= parY * 0.028 * d.z;
      const px = x * w, py = y * h;
      if (streakAmt > 0.03 && d.z > 0.78) { // only ~1 in 5 particles streak
        const cx = w * 0.5, cy = h * 0.42;
        const dx = px - cx, dy = py - cy; const len = Math.hypot(dx, dy) || 1;
        const L = len * 0.055 * streakAmt;
        const [sr, sg, sb] = tokRgb('--disc-9000'); c.strokeStyle = `rgba(${sr},${sg},${sb},0.20)`; c.lineWidth = 1 + d.z;
        c.beginPath(); c.moveTo(px - dx / len * L, py - dy / len * L); c.lineTo(px, py); c.stroke();
      }
      c.globalAlpha = 0.25 + 0.4 * d.z;
      c.fillStyle = d.z > 0.7 ? tok('--color-ink-100') : tok('--color-syn-contract');
      c.beginPath(); c.arc(px, py, d.z * 1.6, 0, 7); c.fill();
    }
    c.restore();
  };
}

export function initStage(opts) {
  const o = Object.assign({ canvas: document.getElementById('gl'), fx: document.getElementById('fx'), halo: document.getElementById('halo'), still: document.getElementById('still'), readyAge: 0 }, opts || {});
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const conn = navigator.connection || {};
  const saveData = !!conn.saveData || /2g|3g/.test(conn.effectiveType || '');
  const qs = new URLSearchParams(location.search);
  const forced = qs.get('shot') !== null ? clamp(parseFloat(qs.get('shot')) || 0, 0, 1) : null;
  const progArg = qs.get('prog') !== null ? clamp(parseFloat(qs.get('prog')) || 0, 0, 1) : 0.5;
  const fixedTime = qs.get('t') !== null ? parseFloat(qs.get('t')) || 0 : null;
  let gl = null, texMgr = null, shaderMgr = null, bloom = null, quad = null, drawFx = null;
  let ok = false, firstFrameAt = 0, frameCount = 0;
  let parYawT = 0, parPitchT = 0, parYaw = 0, parPitch = 0;
  const mobile = () => window.innerWidth <= 768;
  const dprScales = mobile() ? [0.5, 0.4] : [0.75, 0.6, 0.5, 0.4];
  let scaleIdx = 0, lastScaleChange = 0, emaMs = 16, slowFrames = 0, upSince = 0;
  let lastScrollY = -1, lastScrollT = performance.now(), lastFrameT = performance.now();
  let haloCtx = null, lumEma = 0.25, sampTick = 0;
  let visible = !document.hidden, onScreen = true;
  let cur = null;
  function deviceScale() { return dprScales[scaleIdx] * Math.min(window.devicePixelRatio || 1, 2); }
  function resize() {
    if (!ok) return;
    const w = window.innerWidth, h = window.innerHeight, s = deviceScale();
    const iw = Math.max(2, Math.round(w * s)), ih = Math.max(2, Math.round(h * s));
    if (o.canvas.width !== iw || o.canvas.height !== ih) {
      o.canvas.width = iw; o.canvas.height = ih;
      bloom.resize(iw, ih);
    }
    if (o.fx) { const fs = Math.min(window.devicePixelRatio || 1, 1.5); if (o.fx.width !== Math.round(w * fs)) { o.fx.width = Math.round(w * fs); o.fx.height = Math.round(h * fs); } }
  }
  function scrollProgress() {
    if (forced !== null) return forced;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    return max > 0 ? clamp(window.scrollY / max, 0, 1) : 0;
  }
  try {
    gl = o.canvas.getContext('webgl2', { antialias: false, depth: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('no webgl2');
    if (!gl.getExtension('EXT_color_buffer_float') || !gl.getExtension('OES_texture_float_linear') || !gl.getExtension('EXT_texture_filter_anisotropic') || !gl.getExtension('EXT_float_blend')) throw new Error('missing ext');
    model.highDefinition.setValue(false);
    model.highContrast.setValue(true); // ACES stand-in for the AgX-MHC final curve
    model.lensing.setValue(true); model.doppler.setValue(true); model.grid.setValue(false); model.stars.setValue(true);
    texMgr = new TextureManager(document.body, gl);
    shaderMgr = new ShaderManager(model, texMgr, gl);
    quad = createQuad(gl);
    bloom = new Bloom(gl, o.canvas.width || 2, o.canvas.height || 2);
    if (o.fx) drawFx = makeFx(o.fx.getContext('2d'));
    if (o.halo) haloCtx = o.halo.getContext('2d', { willReadFrequently: true });
    ok = true;
    resize();
  } catch (e) {
    ok = false;
    document.body.dataset.stageMode = 'still';
    if (o.still) o.still.classList.add('on');
    return { ok: false, paramAt, scrollProgress, getState: () => paramAt(scrollProgress()) };
  }
  gl.canvas.addEventListener('webglcontextlost', ev => { ev.preventDefault(); document.body.dataset.stageMode = 'still'; ok = false; if (o.still) o.still.classList.add('on'); });
  window.addEventListener('pointermove', ev => {
    if (coarse || reducedMotion) return;
    parYawT = (ev.clientX / window.innerWidth - 0.5) * 2 * 1.2 * D2R;
    parPitchT = -(ev.clientY / window.innerHeight - 0.5) * 2 * 1.2 * D2R;
  }, { passive: true });
  document.addEventListener('visibilitychange', () => { visible = !document.hidden; lastFrameT = performance.now(); });
  let firstFrame = true;
  function frame(now) {
    requestAnimationFrame(frame);
    if (!ok || !visible) return;
    const target = paramAt(scrollProgress());
    // Critically damped follow (§8): exponential smoothing in rAF, log-r.
    if (!cur) cur = { ...target, hole: [...target.hole] };
    const dtS = clamp((now - (lastFrameT || now)) / 1000, 0.001, 0.1);
    const k = 1 - Math.exp(-dtS * 4.2);
    target.vel = clamp(Math.abs(target.p - (cur.p || 0)) / Math.max(dtS, 1e-3), 0, 2);
    cur.r = Math.exp(lerp(Math.log(cur.r), Math.log(target.r), k));
    for (const key of ['incl', 'fov', 'xe', 'T', 'xd', 'bl', 'phiRad', 'e', 'l', 'dr', 'p']) cur[key] = lerp(cur[key], target[key], k);
    cur.hole = [lerp(cur.hole[0], target.hole[0], k), lerp(cur.hole[1], target.hole[1], k)];
    cur.vel = target.vel;
    const P = cur;
    // idle -> 20fps
    const scrolled = window.scrollY !== lastScrollY;
    if (scrolled) { lastScrollT = now; lastScrollY = window.scrollY; }
    if (forced === null && now - lastScrollT > 1500 && now - lastFrameT < 45) return;
    const t0 = performance.now();
    const program = shaderMgr.getProgram();
    if (!program) return;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { document.body.dataset.stageMode = 'still'; ok = false; if (o.still) o.still.classList.add('on'); return; }
    parYaw += (parYawT - parYaw) * 0.06; parPitch += (parPitchT - parPitch) * 0.06;
    applyCamera(P, parYaw, parPitch);
    model.t = fixedTime !== null ? fixedTime : (now / 1000) * 1.5;
    resize();
    const tanFovY = Math.tan(model.fovY / 2);
    const focal = o.canvas.height / (2 * tanFovY);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texMgr.rayDeflectionTexture);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texMgr.rayInverseRadiusTexture);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_CUBE_MAP, texMgr.galaxyTexture);
    const minLod = texMgr.getMinLoadedStarTextureLod();
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_LOD, minLod);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_CUBE_MAP, texMgr.starTexture);
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_CUBE_MAP, texMgr.starTexture2);
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, texMgr.blackbodyTexture);
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_3D, texMgr.dopplerTexture);
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, texMgr.noiseTexture);
    gl.useProgram(program);
    gl.uniform3f(program.cameraSize, o.canvas.width / 2, o.canvas.height / 2, focal);
    gl.uniform4f(program.cameraPosition, model.t, model.r, model.worldTheta, model.worldPhi);
    gl.uniform3f(program.p, model.p[0], model.p[1], model.p[2]);
    gl.uniform4f(program.kS, model.kS[0], model.kS[1], model.kS[2], model.kS[3]);
    gl.uniform3f(program.eTau, model.eTau[1], model.eTau[2], model.eTau[3]);
    gl.uniform3f(program.eW, model.eW[1], model.eW[2], model.eW[3]);
    gl.uniform3f(program.eH, model.eH[1], model.eH[2], model.eH[3]);
    gl.uniform3f(program.eD, model.eD[1], model.eD[2], model.eD[3]);
    gl.uniform1i(program.rayDeflectionTexture, 0); gl.uniform1i(program.rayInverseRadiusTexture, 1);
    gl.uniform1i(program.galaxyCubeTexture, 2); gl.uniform1i(program.starCubeTexture, 3); gl.uniform1i(program.starCubeTexture2, 4);
    gl.uniformMatrix3fv(program.starsOrientation, false, model.starsMatrix);
    gl.uniform1f(program.minStarsLod, minLod);
    gl.uniform1i(program.blackBodyTexture, 5); gl.uniform1i(program.dopplerTexture, 6); gl.uniform1i(program.noiseTexture, 7);
    gl.uniform3f(program.discParams, model.discDensity.getValue(), model.discOpacity.getValue(), model.discTemperature.getValue());
    bloom.begin();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.vertexAttribPointer(program.vertexAttrib, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(program.vertexAttrib);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(program.vertexAttrib);
    bloom.end(model.bloom.getValue(), model.exposure.getValue(), model.highContrast.getValue());
    // film post source canvases (same task, no preserveDrawingBuffer needed)
    if (!(scaleIdx === dprScales.length - 1 && emaMs > 24)) {
      if (o.halo) { const c = o.halo.getContext('2d'); c.drawImage(o.canvas, 0, 0, o.halo.width, o.halo.height); }
    }
    // round 3: adaptive glass — sample the halo downsample's mean luminance
    // (every 20 frames) and raise the dark base alpha behind panels/nav so
    // text stays >=4.5:1 even over the bright disc. --glass-alpha only.
    if (haloCtx && o.halo && (sampTick++ % 20 === 0)) {
      try {
        const img = haloCtx.getImageData(0, 0, o.halo.width, o.halo.height).data;
        let sum = 0, n = 0;
        for (let i = 0; i < img.length; i += 64) { sum += (0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2]) / 255; n++; }
        lumEma += (sum / Math.max(n, 1) - lumEma) * 0.35;
        const alpha = clamp(0.60 + lumEma * 0.55, 0.60, 0.95);
        document.documentElement.style.setProperty('--glass-alpha', alpha.toFixed(3));
      } catch (e) { /* halo not readable yet; defaults hold */ }
    }
    if (drawFx && !reducedMotion) drawFx(P, parYaw, parPitch, fixedTime !== null ? fixedTime * 1000 : now);
    const ms = performance.now() - t0;
    emaMs = emaMs * 0.9 + ms * 0.1; frameCount++;
    if (firstFrame) { firstFrame = false; firstFrameAt = now; document.body.classList.add('gl-ready'); window.__ehReady = true; texMgr.loadMoreStarLevels(false); if (!saveData && !mobile()) setTimeout(() => texMgr.loadMoreStarLevels(true), 4000); } // true unlocks Gaia level 3 (desktop only; levels 1-2 not shipped)
    // adaptive DPR + T2/T3
    if (forced === null && now - lastScaleChange > 1500) {
      if (emaMs > 16 && scaleIdx < dprScales.length - 1) { scaleIdx++; lastScaleChange = now; upSince = now; resize(); }
      else if (emaMs < 10 && scaleIdx > 0) { if (!upSince) upSince = now; if (now - upSince > 2000) { scaleIdx--; lastScaleChange = now; upSince = 0; resize(); } }
      else upSince = 0;
    }
    if (scaleIdx === dprScales.length - 1 && emaMs > 33) { if (++slowFrames > 60) { document.body.dataset.stageMode = 'still'; ok = false; if (o.still) o.still.classList.add('on'); } } else slowFrames = 0;
    lastFrameT = now;
  }
  requestAnimationFrame(frame);
  return { ok: true, paramAt, scrollProgress, getState: () => cur || paramAt(scrollProgress()), get status() { return { emaMs, scaleIdx, frameCount, firstFrameAt }; } };
}
