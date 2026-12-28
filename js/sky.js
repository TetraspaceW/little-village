/* sky.js — renders time-of-day lighting and weather particles.

   Everything here is drawn in screen space, on top of the finished world:
   a color wash for the time of day, then particles for whatever is
   falling. Screen space keeps the particle count independent of map size. */
window.LG = window.LG || {};

LG.sky = (function () {
  let parts = [];
  let kind = null;
  let flash = 0, flashCool = 4;

  /* Color wash for a given time-of-day fraction (0–1): deep blue at
     night, warm at dawn/dusk. */
  function daylight(frac) {
    const stops = [
      [0.00, [16, 24, 54], 0.60],   // small hours
      [0.20, [30, 38, 68], 0.52],
      [0.26, [212, 132, 84], 0.26], // first light
      [0.34, [255, 236, 200], 0.05],
      [0.50, [255, 250, 235], 0.00], // midday
      [0.68, [255, 240, 210], 0.05],
      [0.76, [226, 132, 72], 0.24], // dusk
      [0.84, [46, 50, 88], 0.44],
      [1.00, [16, 24, 54], 0.60]
    ];
    let a = stops[0], b = stops[stops.length - 1];
    for (let i = 0; i < stops.length - 1; i++) {
      if (frac >= stops[i][0] && frac <= stops[i + 1][0]) { a = stops[i]; b = stops[i + 1]; break; }
    }
    const t = (frac - a[0]) / Math.max(0.0001, b[0] - a[0]);
    const c = [0, 1, 2].map(i => Math.round(a[1][i] + (b[1][i] - a[1][i]) * t));
    const alpha = a[2] + (b[2] - a[2]) * t;
    return { rgb: c, alpha };
  }

  function spawn(n, vw, vh, style) {
    for (let i = 0; i < n; i++) {
      parts.push({
        x: Math.random() * (vw + 200) - 100,
        y: Math.random() * vh,
        v: 0.5 + Math.random(),
        s: Math.random(),
        style: style
      });
    }
  }

  function step(dt, vw, vh) {
    if (!vw || !vh) return;
    const info = LG.time.info || {};
    const want = info.particles || null;
    if (want !== kind) { parts = []; kind = want; }
    if (!kind) return;

    const rate = info.rate || 1;
    const target = kind === 'fog' ? 26 : kind === 'haze' ? 18 : Math.round(120 * rate);
    if (parts.length < target) spawn(Math.min(24, target - parts.length), vw, vh, kind);
    if (parts.length > target) parts.length = target;

    const wind = (info.wind || 0.3);
    for (const p of parts) {
      if (kind === 'rain')      { p.x += (60 + 40 * wind) * dt; p.y += (900 * p.v * rate) * dt; }
      else if (kind === 'snow') { p.x += (40 * wind + Math.sin(p.y / 40 + p.s * 6) * 30) * dt; p.y += (90 + 70 * p.v) * rate * dt; }
      else if (kind === 'sand') { p.x += (420 + 260 * p.v) * wind * dt; p.y += Math.sin(p.x / 60 + p.s * 6) * 24 * dt; }
      else if (kind === 'fog')  { p.x += (16 + 10 * p.v) * dt; }
      else if (kind === 'haze') { p.x += (8 + 6 * p.v) * dt; p.y -= 4 * dt; }
      if (p.y > vh + 40) { p.y = -20; p.x = Math.random() * (vw + 200) - 100; }
      if (p.x > vw + 120) { p.x = -100; p.y = Math.random() * vh; }
      if (p.y < -40) p.y = vh + 20;
    }

    if (info.lightning) {
      flashCool -= dt;
      if (flashCool <= 0) { flash = 0.5; flashCool = 3 + Math.random() * 9; }
    }
    if (flash > 0) flash = Math.max(0, flash - dt * 2.2);
  }

  /* Rain, snow and sand fall over the roofs, but not inside the building the
     player is in: its roof (world.roofRects) is cut out with an even-odd
     clip. Fog and haze never are: a hard cut-out in a soft cloud looks
     worse than the overlap. */
  function shelterClip(ctx, vw, vh, roofs) {
    if (!roofs || !roofs.length) return false;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, vw, vh);
    for (const r of roofs) ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip('evenodd');
    return true;
  }

  /* Wisp sprites, one per kind and step of size (nine steps across the
     range), each drawn at the size it's stamped at, rebuilt when the pixel
     ratio changes. A wisp keeps its size for as long as it drifts, so the
     steps never show. They used to be one sprite per kind, scaled down to
     each wisp's size with smoothing on, and at a quarter of the CPU (software
     canvas) the scaling cost ~14 ms a frame for 26 wisps, against ~3 ms
     stamped at size on whole device pixels. Null with no canvas to draw
     on, and the wisps are drawn live. */
  const WISP_STEPS = 8;
  const wispSize = s => ({ rx: 120 + s * 140, ry: 26 + s * 26 });   // s in 0-1, the particle's own
  let wisps = {}, wispDpr = 0;
  function wisp(kind, step, dpr) {
    const d = dpr || 0;
    if (!d) return null;
    if (d !== wispDpr) { wisps = {}; wispDpr = d; }
    const key = kind + step;
    if (key in wisps) return wisps[key];
    let made = null;
    const { rx, ry } = wispSize(step / WISP_STEPS);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(rx * 2 * d);
    canvas.height = Math.ceil(ry * 2 * d);
    const g = canvas.getContext && canvas.getContext('2d');
    if (g && typeof g.ellipse === 'function') {
      g.setTransform(d, 0, 0, d, 0, 0);
      g.fillStyle = kind === 'fog' ? '#e8eef3' : '#f0e6cf';
      g.beginPath();
      g.ellipse(rx, ry, rx, ry, 0, 0, Math.PI * 2);
      g.fill();
      made = { canvas, rx, ry, w: canvas.width / d, h: canvas.height / d };
    }
    wisps[key] = made;
    return made;
  }

  /* Snowflakes are stamped from one sprite per step of size (five steps
     across the range), at whole device pixels. Drawn live, a blizzard was
     384 fills a frame, ~0.7 ms in Firefox; one batched path saved nothing.
     Like wisp(), null with no canvas, and the caller draws live arcs. */
  const FLAKE_STEPS = 4;
  let flakes = [], flakeDpr = 0;
  function flake(step, dpr) {
    if (dpr !== flakeDpr) { flakes = []; flakeDpr = dpr; }
    if (step in flakes) return flakes[step];
    let made = null;
    const r = 1.4 + step / FLAKE_STEPS * 1.8, size = Math.ceil(r + 1) * 2;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.round(size * dpr);
    const g = canvas.getContext && canvas.getContext('2d');
    if (g && typeof g.arc === 'function') {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = 'rgba(255,255,255,.85)';
      g.beginPath(); g.arc(size / 2, size / 2, r, 0, Math.PI * 2); g.fill();
      made = { canvas, half: size / 2, side: canvas.width / dpr };
    }
    flakes[step] = made;
    return made;
  }

  /* The dark — the heavy-weather dim and the time-of-day wash — as the one
     colour and strength they come to laid one over the other, or null when
     there's none. One fill instead of two, and a light can be cut out of
     it as a gradient of that colour (see paintLit). Kept apart from the
     particles so that a light can take it away without taking the rain
     with it. */
  function hexRGB(h) {
    const n = parseInt(String(h).replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function darkTone(info, light) {
    let r = 0, g = 0, b = 0, a = 0;            // premultiplied, as it would sit in a layer
    // Darkening overlay for heavy weather only — see `dim` in time.js. Off (0) by default.
    if (info.dim) {
      const c = hexRGB(info.whiteout ? '#dce8f4' : (LG.time.season().tone || '#5d6472'));
      r = c[0] * info.dim; g = c[1] * info.dim; b = c[2] * info.dim; a = info.dim;
    }
    // Time-of-day color wash
    if (light.alpha > 0.005) {
      const t = light.alpha, c = light.rgb;
      r = c[0] * t + r * (1 - t); g = c[1] * t + g * (1 - t); b = c[2] * t + b * (1 - t);
      a = t + a * (1 - t);
    }
    if (a <= 0) return null;
    return { rgb: Math.round(r / a) + ',' + Math.round(g / a) + ',' + Math.round(b / a), a: a };
  }
  const rgba = (tone, a) => 'rgba(' + tone.rgb + ',' + a.toFixed(3) + ')';

  function paintDark(g, vw, vh, info, light) {
    const tone = darkTone(info, light);
    if (!tone) return;
    g.fillStyle = rgba(tone, tone.a);
    g.fillRect(0, 0, vw, vh);
  }

  /* A light: one the traveller is carrying (see LG.pockets.glow), or a
     street lamp (LG.world.lamps). It is not a glow painted on top: the
     light takes the dark away, so inside `r` the village is in its own
     colours, exactly as by day, with no tint at all. Only the last stretch
     fades back into the night, eased so there's no visible ring. How much
     it cuts follows how dark it is: a lantern does nothing at noon, and at
     dusk it doesn't scrub out the sunset either. */
  const CLEAR = 0.6;               // the part of the radius with no dark left in it at all
  function darkness(light, info) {
    const night = Math.min(1, Math.max(0, (light.alpha - 0.25) / 0.2));
    return Math.max(night, Math.min(1, (info.dim || 0) / 0.3));
  }
  /* How much of the dark a light leaves, as gradient stops from its middle
     out: none of it (bar 1 - k) to CLEAR, then smoothstepped back to all. */
  function lightStops(grad, k, colour) {
    grad.addColorStop(0, colour(1 - k));
    grad.addColorStop(CLEAR, colour(1 - k));
    for (let i = 1; i <= 6; i++) {
      const t = i / 6, e = 1 - t * t * (3 - 2 * t);
      grad.addColorStop(CLEAR + (1 - CLEAR) * t, colour(1 - k * e));
    }
  }
  function cutLight(g, glow, k) {
    const grad = g.createRadialGradient(glow.x, glow.y, 0, glow.x, glow.y, glow.r);
    lightStops(grad, k, left => 'rgba(0,0,0,' + (1 - left).toFixed(3) + ')');
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = grad;
    g.beginPath(); g.arc(glow.x, glow.y, glow.r, 0, Math.PI * 2); g.fill();
    g.globalCompositeOperation = 'source-over';
  }

  /* The dark with lights in it. It used to be drawn whole on a layer of
     its own and the lights cut out of it, but that was three full-screen
     passes (clear, wash, copy) on every frame of every night with a light
     on screen: ~11 ms a frame on a CPU throttled to a quarter speed, with
     a software canvas, where it's ~5 ms painted as below. Now the dark is
     filled straight on, round a box about each light; a light on its own
     fills its box with the dark as a radial gradient, which comes to the
     same as cutting it out; and only lights whose boxes overlap, where each
     takes its share of what dark the other left, still go through a layer,
     the size of their box. Boxes are on whole device pixels, so the fill
     round them and the fill in them meet without a seam. */
  const lightLayers = [];
  function paintLit(ctx, vw, vh, info, light, lit, k, dpr) {
    const tone = darkTone(info, light);
    if (!tone) return;
    const d = dpr || 1;
    const lo = v => Math.floor(v * d) / d, hi = v => Math.ceil(v * d) / d;
    let boxes = lit.map(o => ({
      x0: Math.max(0, lo(o.x - o.r)), y0: Math.max(0, lo(o.y - o.r)),
      x1: Math.min(vw, hi(o.x + o.r)), y1: Math.min(vh, hi(o.y + o.r)), glows: [o]
    })).filter(b => b.x1 > b.x0 && b.y1 > b.y0);
    // Overlapping boxes merge until none overlap.
    for (let merged = true; merged;) {
      merged = false;
      for (let i = 0; i < boxes.length && !merged; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        if (a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1) {
          boxes[i] = { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1),
                       y1: Math.max(a.y1, b.y1), glows: a.glows.concat(b.glows) };
          boxes.splice(j, 1); merged = true; break;
        }
      }
    }
    ctx.fillStyle = rgba(tone, tone.a);
    ctx.beginPath();
    ctx.rect(0, 0, vw, vh);
    boxes.forEach(b => ctx.rect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0));
    ctx.fill('evenodd');
    boxes.forEach((b, i) => {
      const w = b.x1 - b.x0, h = b.y1 - b.y0;
      if (b.glows.length === 1) {
        const o = b.glows[0];
        const grad = ctx.createRadialGradient(o.x, o.y, 0, o.x, o.y, o.r);
        lightStops(grad, k, left => rgba(tone, tone.a * left));
        ctx.fillStyle = grad;
        ctx.fillRect(b.x0, b.y0, w, h);
        return;
      }
      const layer = lightLayers[i] || (lightLayers[i] = document.createElement('canvas'));
      const pw = Math.round(w * d), ph = Math.round(h * d);
      if (layer.width !== pw || layer.height !== ph) { layer.width = pw; layer.height = ph; }
      const g = layer.getContext && layer.getContext('2d');
      if (!g) return;
      g.setTransform(d, 0, 0, d, -b.x0 * d, -b.y0 * d);
      g.clearRect(b.x0, b.y0, w, h);
      g.fillStyle = rgba(tone, tone.a);
      g.fillRect(b.x0, b.y0, w, h);
      b.glows.forEach(o => cutLight(g, o, k));
      ctx.drawImage(layer, b.x0, b.y0, w, h);
    });
  }

  /* `glows` is a list of { x, y, r } in screen pixels, maybe empty. Where
     two overlap, each takes its share of what dark the other left. */
  function draw(ctx, vw, vh, roofs, dpr, glows) {
    const info = LG.time.info || {};
    const light = daylight(LG.time.frac);
    const lit = (glows || []).filter(o => o.r > 0 && o.x > -o.r && o.y > -o.r && o.x < vw + o.r && o.y < vh + o.r);
    const k = lit.length ? darkness(light, info) : 0;
    if (k > 0.01 && typeof document !== 'undefined' && typeof ctx.createRadialGradient === 'function')
      paintLit(ctx, vw, vh, info, light, lit, k, dpr);
    else paintDark(ctx, vw, vh, info, light);

    // draw active particles
    const clipped = (kind === 'rain' || kind === 'snow' || kind === 'sand')
      && shelterClip(ctx, vw, vh, roofs);
    if (kind === 'rain') {
      ctx.strokeStyle = 'rgba(190,215,240,.55)'; ctx.lineWidth = 1.4;
      ctx.beginPath();
      // Slanted the way the drops are actually blowing (rightward, see step()).
      for (const p of parts) { ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + 4, p.y + 16 + p.v * 10); }
      ctx.stroke();
    } else if (kind === 'snow') {
      ctx.fillStyle = 'rgba(255,255,255,.85)';
      for (const p of parts) {
        const f = dpr ? flake(Math.round(p.s * FLAKE_STEPS), dpr) : null;
        if (f) ctx.drawImage(f.canvas, Math.round((p.x - f.half) * dpr) / dpr, Math.round((p.y - f.half) * dpr) / dpr, f.side, f.side);
        else { ctx.beginPath(); ctx.arc(p.x, p.y, 1.4 + p.s * 1.8, 0, Math.PI * 2); ctx.fill(); }
      }
    } else if (kind === 'sand') {
      ctx.strokeStyle = 'rgba(214,180,120,.5)'; ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (const p of parts) { ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - 26 - p.v * 20, p.y + 2); }
      ctx.stroke();
    } else if (kind === 'fog' || kind === 'haze') {
      /* ~26 large filled ellipses a frame, the load that smeared trees in
         Firefox (see the disc sprites in world.js), so they're stamped from
         sprites (see wisp) at whole device pixels, like the flakes. */
      ctx.globalAlpha = kind === 'fog' ? 0.10 : 0.05;
      ctx.fillStyle = kind === 'fog' ? '#e8eef3' : '#f0e6cf';
      for (const p of parts) {
        const w = wisp(kind, Math.round(p.s * WISP_STEPS), dpr);
        if (w) ctx.drawImage(w.canvas, Math.round((p.x - w.rx) * dpr) / dpr, Math.round((p.y - w.ry) * dpr) / dpr, w.w, w.h);
        else {
          const { rx, ry } = wispSize(p.s);
          ctx.beginPath();
          ctx.ellipse(p.x, p.y, rx, ry, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    }
    if (clipped) ctx.restore();

    if (flash > 0) {
      ctx.fillStyle = 'rgba(226,238,255,' + (flash * 0.5).toFixed(3) + ')';
      ctx.fillRect(0, 0, vw, vh);
    }
  }

  return { step, draw, daylight, get count() { return parts.length; } };
})();
