/* =====================================================================
 * qc.js — Kitsu Text Shaper QC (quality control).
 * Logika MURNI (tanpa dependensi Photoshop): cocokkan baris naskah translasi
 * ke string layer teks yang dipanen dari PSD.
 *   - parseScript: hanya baris ber-prefix bubble yang dicek (prefix dilepas).
 *   - runQC: hijau (cocok) / kuning (typo, similarity tinggi) / merah (hilang).
 * Konsep prefix di-port dari auto-typeset src/main.js (_matchLongestPrefix,
 * classifyLine). Expose: window.KitsuQC (+ module.exports utk uji node).
 * ===================================================================== */
(function (root) {
  "use strict";

  // Cocokkan prefix TERPANJANG dari list yang mengawali line (port 1:1).
  function matchLongestPrefix(line, list) {
    var best = null;
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p && line.indexOf(p) === 0 && (!best || p.length > best.length)) best = p;
    }
    return best;
  }

  // "[]: \"\": //" / baris baru / koma → array prefix bersih.
  function parsePrefixList(raw) {
    if (!raw) return [];
    return String(raw)
      .split(/[\r\n]+|\s*,\s*|\s+/)
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length > 0; });
  }

  // Parse naskah → entri per baris. Hanya baris ber-prefix bubble = check:true.
  // lineNo = nomor baris 1-based di teks asli (untuk laporan "baris 112").
  function parseScript(raw, balloonPrefixes) {
    if (!raw) return [];
    var prefixes = Array.isArray(balloonPrefixes) ? balloonPrefixes : parsePrefixList(balloonPrefixes);
    var lines = String(raw).replace(/\r\n?/g, "\n").split("\n");
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var L = lines[i].replace(/\s+$/, ""); // buang trailing ws; jangan trim depan
      var lineNo = i + 1;
      if (!L.trim()) { out.push({ lineNo: lineNo, raw: L, check: false }); continue; }
      var pre = matchLongestPrefix(L, prefixes);
      if (pre) {
        out.push({ lineNo: lineNo, prefix: pre, text: L.slice(pre.length).trim(), raw: L, check: true });
      } else {
        out.push({ lineNo: lineNo, raw: L, check: false });
      }
    }
    return out;
  }

  // Normalisasi pembanding: lipat case + line-break + kutip pintar + dash + ellipsis.
  // Tujuan: beda GAYA lettering (KAPITAL, smart quotes, \r shape-wrap) tak salah-tandai
  // typo; typo nyata tetap tertangkap Levenshtein.
  function normalize(s) {
    return String(s == null ? "" : s)
      .replace(/[\r\n]+/g, " ")
      .replace(/[“”„‟]/g, '"')
      .replace(/[‘’‚‛]/g, "'")
      .replace(/[–—]/g, "-")
      .replace(/…/g, "...")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  // Jarak edit Levenshtein (DP klasik, dua baris).
  function levenshtein(a, b) {
    a = String(a); b = String(b);
    var n = a.length, m = b.length;
    if (n === 0) return m;
    if (m === 0) return n;
    var prev = new Array(m + 1), cur = new Array(m + 1);
    for (var j = 0; j <= m; j++) prev[j] = j;
    for (var i = 1; i <= n; i++) {
      cur[0] = i;
      var ca = a.charCodeAt(i - 1);
      for (var k = 1; k <= m; k++) {
        var cost = (ca === b.charCodeAt(k - 1)) ? 0 : 1;
        var del = prev[k] + 1, ins = cur[k - 1] + 1, sub = prev[k - 1] + cost;
        cur[k] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[m];
  }

  function similarity(a, b) {
    var max = Math.max(a.length, b.length);
    if (max === 0) return 1;
    return 1 - levenshtein(a, b) / max;
  }

  // Bangun pool dari docs host.
  //   entries : [{norm,file,raw}]                 — untuk fuzzy match.
  //   exact   : { norm: file }                    — uji exact O(1) (file pertama).
  //   dupMax  : { norm: {count,file} }            — jumlah kemunculan PERSIS TERBANYAK
  //             dalam SATU dokumen (≥2 = teks dobel; per-dok agar baris sah berulang
  //             di halaman berbeda saat batch tidak salah-tandai).
  function buildPool(docs) {
    var entries = [], exact = {}, dupMax = {};
    for (var d = 0; d < docs.length; d++) {
      var doc = docs[d] || {};
      var file = doc.name || "";
      var texts = Array.isArray(doc.texts) ? doc.texts : [];
      var perDoc = {}; // norm → count di dok ini
      for (var i = 0; i < texts.length; i++) {
        var nrm = normalize(texts[i]);
        if (!nrm) continue;
        entries.push({ norm: nrm, file: file, raw: texts[i] });
        if (!(nrm in exact)) exact[nrm] = file;
        perDoc[nrm] = (perDoc[nrm] || 0) + 1;
      }
      for (var key in perDoc) {
        if (!perDoc.hasOwnProperty(key)) continue;
        if (!(key in dupMax) || perDoc[key] > dupMax[key].count) {
          dupMax[key] = { count: perDoc[key], file: file };
        }
      }
    }
    return { entries: entries, exact: exact, dupMax: dupMax };
  }

  // QC: tiap baris check:true → ok | typo | missing.
  function runQC(parsed, docs, threshold) {
    var th = (typeof threshold === "number" && threshold > 0) ? threshold : 0.85;
    var pool = buildPool(docs || []);
    var results = [];
    for (var i = 0; i < parsed.length; i++) {
      var e = parsed[i];
      if (!e.check) continue;
      var nrm = normalize(e.text);
      if (nrm && (nrm in pool.exact)) {
        var dm = pool.dupMax[nrm];
        if (dm && dm.count >= 2) {
          results.push({ lineNo: e.lineNo, status: "dup", text: e.text, file: dm.file, count: dm.count });
        } else {
          results.push({ lineNo: e.lineNo, status: "ok", text: e.text, file: pool.exact[nrm] });
        }
        continue;
      }
      // similarity terbaik ke seluruh pool
      var bestSim = -1, bestFile = "", bestRaw = "";
      for (var j = 0; j < pool.entries.length; j++) {
        var s = similarity(nrm, pool.entries[j].norm);
        if (s > bestSim) { bestSim = s; bestFile = pool.entries[j].file; bestRaw = pool.entries[j].raw; }
      }
      if (bestSim >= th && bestSim < 1) {
        results.push({ lineNo: e.lineNo, status: "typo", text: e.text, file: bestFile, psdText: bestRaw, sim: bestSim });
      } else {
        results.push({ lineNo: e.lineNo, status: "missing", text: e.text, file: "", sim: bestSim < 0 ? 0 : bestSim });
      }
    }
    return results;
  }

  root.KitsuQC = {
    matchLongestPrefix: matchLongestPrefix,
    parsePrefixList: parsePrefixList,
    parseScript: parseScript,
    normalize: normalize,
    levenshtein: levenshtein,
    similarity: similarity,
    runQC: runQC
  };

  if (typeof module !== "undefined" && module.exports) module.exports = root.KitsuQC;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));
