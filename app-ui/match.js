// «صوّر حاجة»: does the camera see the same thing as the saved picture?
// Shape (edge directions on an 8x8 grid) and colour (4x4 grid), compared at a
// few zooms and offsets because nobody stands in the same spot at 7 am.
(function (root) {
  const N = 64, C = 8, B = 8;
  function features(px) {            // px: RGBA of an N x N picture
    const g = new Float32Array(N * N), cb = new Float32Array(16), cr = new Float32Array(16);
    for (let i = 0; i < N * N; i++) {
      const r = px[i * 4], gr = px[i * 4 + 1], b = px[i * 4 + 2], y = .299 * r + .587 * gr + .114 * b;
      g[i] = y;
      const k = (i / N >> 4) * 4 + ((i % N) >> 4), s = Math.max(40, y);
      cb[k] += (b - y) / s / 256; cr[k] += (r - y) / s / 256;
    }
    const h = new Float32Array(C * C * B); let total = 0;
    for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
      const dx = g[y * N + x + 1] - g[y * N + x - 1], dy = g[(y + 1) * N + x] - g[(y - 1) * N + x], m = Math.hypot(dx, dy);
      if (m < 6) continue;
      const a = ((Math.atan2(dy, dx) + Math.PI) / Math.PI * B) % B | 0;
      h[((y >> 3) * C + (x >> 3)) * B + a] += m; total += m;
    }
    const floor = total / (C * C) * .35 + 1e-6;
    let n = 0;
    for (let c = 0; c < C * C; c++) {
      let s = 0; for (let b = 0; b < B; b++) s += h[c * B + b] ** 2;
      s = Math.sqrt(s) + floor; for (let b = 0; b < B; b++) { h[c * B + b] /= s; n += h[c * B + b] ** 2; }
    }
    n = Math.sqrt(n) || 1;
    return { h: Array.from(h, (v) => Math.round(v / n * 1e4) / 1e4), c: Array.from([...cb, ...cr], (v) => Math.round(v * 1e3) / 1e3), e: Math.round(total / (N * N) * 10) / 10 };
  }
  function similar(a, b) {
    let d = 0, k = 0;
    for (let i = 0; i < a.h.length; i++) d += a.h[i] * b.h[i];
    for (let i = 0; i < a.c.length; i++) k += Math.abs(a.c[i] - b.c[i]);
    return d * .75 + Math.max(0, 1 - k / a.c.length * 5) * .25;
  }
  // Draws crops of a video/canvas/image and returns their features.
  function scan(src, w, h, zooms) {
    const cv = scan.cv || (scan.cv = document.createElement("canvas")); cv.width = cv.height = N;
    const ctx = cv.getContext("2d", { willReadFrequently: true }), side = Math.min(w, h), out = [];
    for (const z of zooms) {
      const s = side * z, off = z === 1 ? [0] : [-1, 0, 1];
      for (const oy of off) for (const ox of off) {
        ctx.drawImage(src, (w - s) / 2 + ox * side * .1, (h - s) / 2 + oy * side * .1, s, s, 0, 0, N, N);
        out.push(features(ctx.getImageData(0, 0, N, N).data));
      }
    }
    return out;
  }
  root.Match = {
    PASS: .66,
    reference(src, w, h) { return scan(src, w, h, [1]).concat(scan(src, w, h, [.8])[4]); },
    // A blank wall or a covered lens matches anything: refuse it.
    plain(ref) { return ref[0].e < 5; },
    score(ref, src, w, h) {
      let best = 0;
      for (const f of scan(src, w, h, [1, .85, .7])) for (const r of ref) best = Math.max(best, similar(r, f));
      return best;
    },
  };
})(typeof window === "undefined" ? globalThis : window);
