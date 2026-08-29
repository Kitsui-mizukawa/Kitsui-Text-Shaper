/* =====================================================================
 * LOGIC SHAPER
 * shaper.js — Psacs-kp v3 (Sine-fast v3) line-breaking.
 * PORT 1:1 dari "test shaping sinefastv3.html" (yang sendiri 1:1 dari
 * auto-typeset src/main.js). Mode estimate-width (panel tak bisa mengukur
 * font PS asli) — siluet relatif; ukuran akhir diserahkan ke reflow PS.
 * Expose: window.KitsuShaper.wrapTextToShapeV3(text, sel, opts)
 * ===================================================================== */
(function (root) {
  "use strict";

  let CHAR_WIDTH_FACTOR = 0.55;

  // JANGAN DIUBAH YA CANTIK TAR NGACO
  // ── konstanta v3 (default terkalibrasi, identik main.js) ──
  let V3_SOFTEN_EXP = 0.6;
  let V3_FLOOR = 0.15;
  let V3_PUNCT_BONUS = 0.02;
  const V3_PUNCT_RE = /[,.!?;:…"”’)\]]$/;
  let V3_MONO_SLACK = 0.08;
  let V3_MONO_WEIGHT = 4;
  let V3_ASPECT_BIAS = 0.8;
  let V3_ASPECT_WEIGHT = 0.2;
  let V3_LEADING = 1.4;
  let V3_MIN_WORDS_PER_LINE = 2;

  let _log = [];
  function vlog(msg, type) { _log.push((type === "warn" ? "⚠ " : "") + msg); }

  function _measureWordWidthsEstimate(words, fontSize) {
    const factor = CHAR_WIDTH_FACTOR * fontSize;
    const widths = new Map();
    for (const w of words) {
      if (!widths.has(w)) widths.set(w, w.length * factor);
    }
    return { widths: widths, spaceWidth: factor }; // space ≈ 1 char
  }

  // DP state diperluas (endIdx, startIdx) baris terakhir untuk penalti
  // non-unimodal antar baris bertetangga. Return {ranges, cost} / null.
  function _dpFitWordsV3(W, L, P, spaceWidth, targetW, maxWidth, edgeMin, peakW) {
    const M = W.length, N = targetW.length;
    if (M === 0 || M < N) return null;
    const pW = new Array(M + 1).fill(0), pL = new Array(M + 1).fill(0);
    for (let i = 0; i < M; i++) { pW[i + 1] = pW[i] + W[i]; pL[i + 1] = pL[i] + L[i]; }
    const lineW = (a, b) => pW[b] - pW[a] + (b - a - 1) * spaceWidth; // O(1)
    const lineL = (a, b) => pL[b] - pL[a];                           // O(1)

    const dir = new Array(N).fill(0);
    for (let j = 2; j <= N; j++) {
      const dt = targetW[j - 1] - targetW[j - 2];
      dir[j - 1] = dt > 1e-9 ? 1 : (dt < -1e-9 ? -1 : 0);
    }

    const fitCost = (j, a, b) => {
      const t = targetW[j - 1];
      const d = (lineW(a, b) - t) / t; // relative: error baris tepi dihukum berat
      let c = d * d;
      if (b < M && P[b - 1]) c = Math.max(0, c - V3_PUNCT_BONUS); // break di batas frasa
      return c;
    };
    const monoCost = (wPrev, wCur, d) => {
      if (d === 0) return 0;
      const v = (d > 0 ? (wPrev - wCur) : (wCur - wPrev)) / peakW - V3_MONO_SLACK;
      return v > 0 ? V3_MONO_WEIGHT * v * v : 0;
    };

    const STRIDE = M + 1;
    const SZ = STRIDE * STRIDE; // state id = endIdx*STRIDE + startIdx
    const INF = Number.POSITIVE_INFINITY;
    let cur = new Float64Array(SZ).fill(INF);
    const pars = [];

    for (let i = 1; i <= M - (N - 1); i++) {
      const w = lineW(0, i);
      if (w > maxWidth && i > 1) break;
      if (N > 1 && lineL(0, i) <= edgeMin) continue;
      cur[i * STRIDE] = fitCost(1, 0, i);
    }

    for (let j = 2; j <= N; j++) {
      const next = new Float64Array(SZ).fill(INF);
      const par = new Int16Array(SZ).fill(-1);
      const isLast = (j === N);
      const iMax = M - (N - j + 1);
      for (let i = j - 1; i <= iMax; i++) {
        const rowI = i * STRIDE;
        for (let k = 0; k < i; k++) {
          const base = cur[rowI + k];
          if (base === INF) continue;
          const wPrev = lineW(k, i);
          const lEnd = isLast ? M : (M - (N - j));
          for (let l = isLast ? M : (i + 1); l <= lEnd; l++) {
            const w = lineW(i, l);
            if (w > maxWidth && (l - i) > 1) break;
            if (isLast && lineL(i, l) <= edgeMin) continue;
            const c = base + fitCost(j, i, l) + monoCost(wPrev, w, dir[j - 1]);
            const id = l * STRIDE + i;
            if (c < next[id]) { next[id] = c; par[id] = k; }
          }
        }
      }
      pars.push(par);
      cur = next;
    }

    let best = INF, bestK = -1;
    const rowM = M * STRIDE;
    for (let k = 0; k < M; k++) {
      if (cur[rowM + k] < best) { best = cur[rowM + k]; bestK = k; }
    }
    if (best === INF) return null;

    const ranges = [];
    let ei = M, sk = bestK;
    for (let j = N; j >= 1; j--) {
      ranges.unshift([sk, ei]);
      if (j > 1) {
        const pk = pars[j - 2][ei * STRIDE + sk];
        ei = sk; sk = pk;
      }
    }
    return { ranges: ranges, cost: best };
  }

  function _wrapSineFastV3(words, widths, spaceWidth, naturalTotalW, aspect, lineH, shape, edgeMin) {
    const M = words.length;
    const W = words.map(w => widths.get(w) || 0);
    const L = words.map(w => w.length);
    const P = words.map(w => V3_PUNCT_RE.test(w));
    const maxWordW = W.reduce((a, b) => Math.max(a, b), 0);

    const Nmin = 2;
    const minWords = Math.max(1, V3_MIN_WORDS_PER_LINE);
    const Nmax = Math.max(Nmin, Math.min(M, 12, Math.floor(M / minWords)));
    const targetAspect = Math.max(0.05, aspect * V3_ASPECT_BIAS);

    function search(edge) {
      let bestRanges = null, bestScore = Infinity, bestN = 0;
      let bestTargets = null, bestPeak = 0;
      for (let N = Nmin; N <= Nmax; N++) {
        const f = new Array(N);
        let mean = 0;
        for (let i = 0; i < N; i++) {
          const u = (2 * i + 1) / N - 1;
          let base;
          if (shape === "diamond") base = 1 - Math.abs(u);
          else if (shape === "sine") base = Math.cos(Math.PI * u / 2);
          else base = Math.sqrt(Math.max(0, 1 - u * u));
          f[i] = Math.max(Math.pow(base, V3_SOFTEN_EXP), V3_FLOOR);
          mean += f[i];
        }
        mean /= N;
        const peakW = naturalTotalW / (N * mean);
        const targetW = f.map(x => x * peakW);
        const maxLineW = Math.max(peakW * 1.05, maxWordW);
        const res = _dpFitWordsV3(W, L, P, spaceWidth, targetW, maxLineW, edge, peakW);
        if (!res) { vlog("  Psacs-kp v3 Try N=" + N + " → infeasible"); continue; }
        const blockAspect = (N * lineH) / peakW;
        const aDev = Math.log(blockAspect / targetAspect);
        const score = res.cost / N + V3_ASPECT_WEIGHT * aDev * aDev;
        vlog("  Try N=" + N + " peakW=" + peakW.toFixed(1) +
          " fit=" + (res.cost / N).toFixed(3) + " blockAR=" + blockAspect.toFixed(2) +
          " aDev=" + aDev.toFixed(2) + " score=" + score.toFixed(3));
        if (score < bestScore) {
          bestScore = score; bestN = N; bestRanges = res.ranges;
          bestTargets = targetW; bestPeak = peakW;
        }
      }
      return { ranges: bestRanges, score: bestScore, N: bestN, targets: bestTargets, peakW: bestPeak };
    }

    let r = search(edgeMin);
    if (!r.ranges && edgeMin > 0) {
      vlog("Psacs-kp v3: edge constraint infeasible → retry tanpa edge constraint", "warn");
      r = search(0);
    }
    if (!r.ranges) {
      vlog("Psacs-kp v3: tak ada layout feasible → 1 baris", "warn");
      return { lines: [words.slice()], bestN: 1, targets: null, peakW: 0, widths: widths, spaceWidth: spaceWidth };
    }
    vlog("► bestN=" + r.N + " score=" + r.score.toFixed(3) +
      " (shape=" + shape + ", edgeMin=" + edgeMin + ")");
    return {
      lines: r.ranges.map(rg => words.slice(rg[0], rg[1])),
      bestN: r.N,
      targets: r.targets,
      peakW: r.peakW,
      widths: widths,
      spaceWidth: spaceWidth
    };
  }

  function wrapTextToShapeV3(text, sel, opts) {
    _log = [];
    opts = opts || {};
    const shape = opts.wrapShape || "sine";
    const collapsed = String(text || "").replace(/\s+/g, " ").trim();
    if (!collapsed) return { lines: [], bestN: 0, widths: new Map(), spaceWidth: 0 };
    const words = collapsed.split(" ").filter(s => s.length > 0);
    if (words.length < 2) return { lines: [[collapsed]], bestN: 1, widths: new Map(), spaceWidth: 0 };

    const fontSize = opts.fontSize || 12;
    const est = _measureWordWidthsEstimate(words, fontSize);
    const widths = est.widths;
    const spaceWidth = est.spaceWidth;

    let naturalTotalW = 0;
    for (let i = 0; i < words.length; i++) naturalTotalW += widths.get(words[i]) || 0;
    naturalTotalW += (words.length - 1) * spaceWidth;

    const selW = sel.right - sel.left;
    const selH = sel.bottom - sel.top;
    const aspect = (selH > 0 && selW > 0) ? (selH / selW) : 1;
    const lineH = fontSize * V3_LEADING;

    return _wrapSineFastV3(words, widths, spaceWidth, naturalTotalW,
      aspect, lineH, shape,
      (opts.edgeMinLetters != null ? opts.edgeMinLetters : 3));
  }

  // Set konstanta v3 dari objek (key yang tak ada diabaikan). edgeMin TIDAK di sini
  // (dipass via opts.edgeMinLetters di wrapTextToShapeV3).
  function setConsts(c) {
    if (!c) return;
    if (c.softenExp != null) V3_SOFTEN_EXP = c.softenExp;
    if (c.floor != null) V3_FLOOR = c.floor;
    if (c.punctBonus != null) V3_PUNCT_BONUS = c.punctBonus;
    if (c.monoSlack != null) V3_MONO_SLACK = c.monoSlack;
    if (c.monoWeight != null) V3_MONO_WEIGHT = c.monoWeight;
    if (c.aspectBias != null) V3_ASPECT_BIAS = c.aspectBias;
    if (c.aspectWeight != null) V3_ASPECT_WEIGHT = c.aspectWeight;
    if (c.leading != null) V3_LEADING = c.leading;
    if (c.minWords != null) V3_MIN_WORDS_PER_LINE = c.minWords;
    if (c.charWidthFactor != null && c.charWidthFactor > 0) CHAR_WIDTH_FACTOR = c.charWidthFactor;
  }

  // Default float terkalibrasi (untuk Reset & seed state UI). edgeMin disertakan
  // sebagai kemudahan UI walau bukan const modul.
  function getDefaults() {
    return {
      softenExp: 0.6, floor: 0.15, punctBonus: 0.02,
      monoSlack: 0.08, monoWeight: 4, aspectBias: 0.8,
      aspectWeight: 0.2, leading: 1.4, edgeMin: 3,
      minWords: 2, charWidthFactor: 0.55
    };
  }

  root.KitsuShaper = {
    wrapTextToShapeV3: wrapTextToShapeV3,
    setConsts: setConsts,
    getDefaults: getDefaults,
    setCharWidthFactor: function (v) { if (v > 0) CHAR_WIDTH_FACTOR = v; },
    getLog: function () { return _log.slice(); }
  };
})(window);
