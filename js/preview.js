/* =====================================================================
 * preview.js — render preview siluet teks (port renderResult /
 * _renderBatchPreview dari sinefastv3.html). Murni DOM, tanpa Photoshop.
 * Expose: window.KitsuPreview.render({stage, metrics, res, sel, fontSize, shape, max})
 * ===================================================================== */
(function (root) {
  "use strict";

  function _lineWidths(res) {
    return (res.lines || []).map(row => {
      let w = 0;
      for (let j = 0; j < row.length; j++) {
        if (j > 0) w += (res.spaceWidth || 0);
        w += (res.widths ? (res.widths.get(row[j]) || 0) : 0);
      }
      return Math.round(w);
    });
  }

  // Render selection-box (balon) + text-box ter-center, di-skala agar muat `max` px.
  function render(opts) {
    const stage = opts.stage;
    const sel = opts.sel;
    const res = opts.res || { lines: [] };
    const shape = opts.shape || "sine";
    const fontSize = opts.fontSize || 18;
    const max = opts.max || 300;

    const selW = Math.max(1, sel.right - sel.left);
    const selH = Math.max(1, sel.bottom - sel.top);
    const s = Math.min(max / selW, max / selH);
    const pvW = Math.round(selW * s), pvH = Math.round(selH * s);

    let selStyle = `width:${pvW}px;height:${pvH}px;`;
    if (shape === "ellipse" || shape === "sine") selStyle += "border-radius:50%;";
    else if (shape === "diamond") selStyle += "transform:rotate(45deg) scale(0.7);";

    const rows = (res.lines || [])
      .map(r => `<div class="pv-row">${_esc(r.join(" "))}</div>`)
      .join("");

    stage.innerHTML =
      `<div class="pv-stage" style="width:${pvW}px;height:${pvH}px;">` +
      `<div class="pv-selbox" style="${selStyle}"></div>` +
      `<div class="pv-textbox" style="font-size:${(fontSize * s).toFixed(1)}px;">${rows}</div>` +
      `</div>`;

    if (opts.metrics) {
      const lw = _lineWidths(res);
      const wordCount = (res.lines || []).reduce((a, r) => a + r.length, 0);
      const asp = (selH / selW).toFixed(2);
      opts.metrics.textContent =
        `lines: ${res.bestN || 0}  ·  words: ${wordCount}  ·  box ${Math.round(selW)}×${Math.round(selH)} (aspect ${asp})` +
        (res.targets ? `\ntarget: [${res.targets.map(x => Math.round(x)).join(", ")}]` : "") +
        `\nactual: [${lw.join(", ")}]`;
    }
  }

  function _esc(str) {
    return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  // Hasil baris → string siap-tempel (kata dipisah spasi, baris dipisah \r).
  function linesToText(res) {
    return (res.lines || []).map(r => r.join(" ")).join("\r");
  }

  root.KitsuPreview = { render: render, linesToText: linesToText };
})(window);
