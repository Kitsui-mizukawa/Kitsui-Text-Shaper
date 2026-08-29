/* =====================================================================
 * main.js — glue panel Kitsu Text Shaper.
 * Alur (TANPA polling/auto-detect):
 *   1. user buat selection (bubble) → 2. tekan SCAN (deteksi+pilih layer teks
 *   di dalam selection, ambil teks) → 3. atur shape (preview live, murni JS)
 *   → 4. tekan tombol yg sama (kini PASTE) → teks ditempel ke layer itu.
 * Tunable v3 disimpan di state.consts (sumber kebenaran); slider main & settings
 * di-sinkron lewat data-const. Flyout "Settings…" menavigasi ke #view-settings
 * (slider tak bisa di flyout native CEP).
 * ===================================================================== */
(function () {
  "use strict";

  var cs = new CSInterface();
  var FLYOUT_EVENT = "com.adobe.csxs.events.flyoutMenuClicked";

  var state = {
    text: "",
    shape: "sine",
    fontSize: 18,          // hanya untuk skala preview
    selW: 320,
    selH: 280,
    livePreview: true,
    resizeOnPaste: true,
    useSelectionBounds: true, // true=ukuran box dari selection, false=dari bounds layer
    qcInput: "",               // naskah QC, dipersistenkan
    qcPrefixes: '[]: "": //',  // prefix bubble yang di-QC
    qcThreshold: 0.85,         // ambang similarity typo vs missing
    qcBatch: false,            // true=periksa semua dokumen terbuka
    resizeStep: 2,             // langkah resize font (px) per klik − / +
    removeTail: 8,             // hapus ekor balon (px) sebelum recenter; 0 = mati
    _pendingResize: 0,         // akumulasi delta resize saat busy (anti-buang klik)
    consts: window.KitsuShaper.getDefaults(), // {softenExp, floor, ..., edgeMin, ...}
    mode: "scan",          // "scan" | "paste"
    busy: false,
    _lastRes: null,
    _scanBounds: null      // {sel:{w,h}, layer:{w,h}} hasil scan terakhir
  };

  var el = {};
  function $(id) { return document.getElementById(id); }

  /* ----------------- tema dari host ----------------- */
  function applyTheme() {
    try {
      var info = cs.getHostEnvironment().appSkinInfo;
      var c = info.panelBackgroundColor.color;
      var bg = "rgb(" + Math.round(c.red) + "," + Math.round(c.green) + "," + Math.round(c.blue) + ")";
      var light = (c.red + c.green + c.blue) / 3 > 127;
      document.body.style.backgroundColor = bg;
      document.body.classList.toggle("theme-light", light);
    } catch (e) { /* default CSS dark */ }
  }

  /* ----------------- render preview ----------------- */
  function render() {
    window.KitsuShaper.setConsts(state.consts);
    var res = window.KitsuShaper.wrapTextToShapeV3(state.text, {
      left: 0, top: 0, right: state.selW, bottom: state.selH
    }, { wrapShape: state.shape, fontSize: state.fontSize, edgeMinLetters: state.consts.edgeMin });

    state._lastRes = res;
    window.KitsuPreview.render({
      stage: el.stage, metrics: el.metrics,
      res: res, sel: { left: 0, top: 0, right: state.selW, bottom: state.selH },
      fontSize: state.fontSize, shape: state.shape, max: 280
    });
    el.output.value = window.KitsuPreview.linesToText(res);
  }

  function renderIfLive() { if (state.livePreview) render(); }

  /* ----------------- tunable (slider const generik) ----------------- */
  function fmtVal(val, mult) {
    if (mult === 1000) return val.toFixed(3);
    if (mult === 100) return val.toFixed(2);
    if (mult === 10) return val.toFixed(1);
    return String(Math.round(val));
  }

  // Set satu const + sinkron SEMUA slider ber-data-const sama (main & settings).
  function setConst(name, val) {
    state.consts[name] = val;
    var sliders = document.querySelectorAll('.cslider[data-const="' + name + '"]');
    for (var i = 0; i < sliders.length; i++) {
      var s = sliders[i], mult = +s.getAttribute("data-mult");
      s.value = Math.round(val * mult);
      var lbl = s.parentNode.querySelector(".val");
      if (lbl) lbl.textContent = fmtVal(val, mult);
    }
  }

  // Tulis seluruh state.consts ke semua slider (init / reset).
  function applyConstsToUI() {
    var sliders = document.querySelectorAll(".cslider");
    for (var i = 0; i < sliders.length; i++) {
      var s = sliders[i], name = s.getAttribute("data-const"), mult = +s.getAttribute("data-mult");
      var val = state.consts[name];
      if (val == null) continue;
      s.value = Math.round(val * mult);
      var lbl = s.parentNode.querySelector(".val");
      if (lbl) lbl.textContent = fmtVal(val, mult);
    }
  }

  function onConstInput() {
    var name = this.getAttribute("data-const");
    var mult = +this.getAttribute("data-mult");
    setConst(name, (+this.value) / mult);
    renderIfLive();
    saveSettingsDebounced();
  }

  /* ----------------- tombol bentuk ----------------- */
  function updateShapeButtons() {
    var btns = el.shapeBtns.querySelectorAll("button[data-shape]");
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("active", btns[i].getAttribute("data-shape") === state.shape);
    }
  }

  /* ----------------- tombol dua-keadaan ----------------- */
  function setMode(m) {
    state.mode = m;
    el.btnMain.textContent = (m === "scan") ? "Scan selection" : "Paste & shape";
    el.btnMain.classList.toggle("is-scan", m === "scan");
    el.btnMain.classList.toggle("is-paste", m === "paste");
  }

  function onMainClick() {
    if (state.mode === "scan") scan();
    else paste();
  }

  /* ----------------- SCAN ----------------- */
  function scan() {
    if (state.busy) return;
    state.busy = true;
    setStatus("Scanning selection…");
    cs.evalScript("scanTextLayerInSelection()", function (raw) {
      state.busy = false;
      if (raw === "EvalScript error." || raw === "EvalScript error") {
        setStatus("Host failed to load. Check host/host.jsx."); return;
      }
      if (!raw) { setStatus("Host did not respond."); return; }
      var info;
      try { info = JSON.parse(raw); } catch (e) {
        setStatus("Invalid host response: " + String(raw).slice(0, 80)); return;
      }
      if (info.error) {
        if (info.error === "doc") setStatus("Open a document first.");
        else if (info.error === "noSelection") setStatus("Make a selection first, then Scan.");
        else if (info.error === "noTextLayer") setStatus("No text layer inside the selection.");
        else setStatus("Host error: " + (info.message || info.error));
        return;
      }
      state.text = info.text || "";
      state.fontSize = info.fontSize || 18;
      state._scanBounds = { sel: info.selBounds || null, layer: info.layerBounds || null };
      applyScanBounds();
      syncControls();
      render();
      setMode("paste");
      setStatus("Scanned (" + countWords(state.text) + " words). Adjust shape, then Paste.");
    });
  }

  /* ----------------- PASTE ----------------- */
  function paste() {
    if (state.busy) return;
    var res = state._lastRes;
    if (!res) { render(); res = state._lastRes; }

    var shaped = window.KitsuPreview.linesToText(res);
    if (!shaped) { setStatus("No text to paste. Scan first."); return; }

    var payload = JSON.stringify({ text: shaped, resizeOnPaste: state.resizeOnPaste });
    state.busy = true;
    setStatus("Pasting…");
    cs.evalScript("setShapedText(" + payload + ")", function (err) {
      state.busy = false;
      if (err === "doc") setStatus("Open a document first.");
      else if (err === "layer") setStatus("Active layer is not a text layer.");
      else if (err && String(err).indexOf("exception") === 0) setStatus("Error: " + err);
      else { setMode("scan"); setStatus("Done Pasting"); }
    });
  }

  /* ----------------- CANCEL (clear scanned text) ----------------- */
  function cancel() {
    state.text = "";
    state._scanBounds = null;
    state._lastRes = null;
    el.text.value = "";
    setMode("scan");
    render();
    setStatus("Cleared. Make a selection, then Scan.");
  }

  /* ----------------- Recenter & Resize (panel utama) ----------------- */
  // Recenter = deteksi layer teks di selection + align ke tengah + hapus selection,
  // SEKALIGUS berfungsi seperti Scan (isi buffer panel) → user bisa langsung Paste.
  function recenter() {
    if (state.busy) return;
    state.busy = true;
    setStatus("Recentering…");
    cs.evalScript("recenterToSelection(" + (state.removeTail || 0) + ")", function (raw) {
      state.busy = false;
      if (raw === "EvalScript error." || raw === "EvalScript error") {
        setStatus("Host failed to load. Check host/host.jsx."); return;
      }
      if (!raw) { setStatus("Host did not respond."); return; }
      var info;
      try { info = JSON.parse(raw); } catch (e) {
        setStatus("Invalid host response: " + String(raw).slice(0, 80)); return;
      }
      if (info.error) {
        if (info.error === "doc") setStatus("Open a document first.");
        else if (info.error === "noSelection") setStatus("Make a selection (bubble) first.");
        else if (info.error === "noTextLayer") setStatus("No text layer inside the selection.");
        else setStatus("Host error: " + (info.message || info.error));
        return;
      }
      state.text = info.text || "";
      state.fontSize = info.fontSize || 18;
      state._scanBounds = { sel: info.selBounds || null, layer: info.layerBounds || null };
      applyScanBounds();
      syncControls();
      render();
      setMode("paste");
      setStatus("Recentered).");
    });
  }

  function _sendResize(delta) {
    state.busy = true;
    cs.evalScript("resizeFontByPx(" + delta + ")", function (res) {
      state.busy = false;
      if (res === "doc") setStatus("Open a document first.");
      else if (res === "layer") setStatus("Active layer is not a text layer.");
      else if (res && String(res).indexOf("exception") === 0) setStatus("Error: " + res);
      else setStatus("Font ≈ " + res + " px ✓");
      // Flush klik yang terkumpul selagi busy → satu panggilan gabungan.
      if (state._pendingResize) {
        var pend = state._pendingResize; state._pendingResize = 0;
        _sendResize(pend);
      }
    });
  }

  // Klik − / + beruntun: bila masih busy, AKUMULASI delta (jangan dibuang) lalu
  // kirim sekali setelah operasi berjalan selesai → responsif tanpa antri lama.
  function resizeFont(dir) {
    var delta = (dir > 0 ? 1 : -1) * (state.resizeStep || 2);
    if (state.busy) { state._pendingResize = (state._pendingResize || 0) + delta; return; }
    _sendResize(delta);
  }

  /* ----------------- QC (quality control) ----------------- */
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function baseName(f) { return String(f || "").replace(/\.[^.]+$/, ""); }

  function qcScan() {
    if (state.busy) return;
    var prefixes = window.KitsuQC.parsePrefixList(state.qcPrefixes);
    if (!prefixes.length) { setStatus("Set at least one bubble prefix first."); return; }
    var parsed = window.KitsuQC.parseScript(el.qcInput.value || "", prefixes);
    var nCheck = 0;
    for (var i = 0; i < parsed.length; i++) if (parsed[i].check) nCheck++;
    if (!nCheck) { setStatus("No prefixed bubble lines found in the script."); return; }

    state.busy = true;
    setStatus("Scanning document(s)…");
    cs.evalScript("getAllTextContents(" + (state.qcBatch ? "true" : "false") + ")", function (resp) {
      state.busy = false;
      if (resp === "EvalScript error." || resp === "EvalScript error") {
        setStatus("Host failed to load. Check host/host.jsx."); return;
      }
      if (!resp) { setStatus("Host did not respond."); return; }
      var info;
      try { info = JSON.parse(resp); } catch (e) {
        setStatus("Invalid host response: " + String(resp).slice(0, 80)); return;
      }
      if (info.error) {
        if (info.error === "doc") setStatus("Open a document first.");
        else setStatus("Host error: " + (info.message || info.error));
        return;
      }
      renderQC(window.KitsuQC.runQC(parsed, info.docs || [], state.qcThreshold));
    });
  }

  function renderQC(results) {
    var nOk = 0, nDup = 0, nTypo = 0, nMissing = 0, rows = "", probs = "";
    for (var i = 0; i < results.length; i++) {
      var r = results[i];
      if (r.status === "ok") nOk++;
      else if (r.status === "dup") nDup++;
      else if (r.status === "typo") nTypo++;
      else nMissing++;

      rows += '<div class="qc-row ' + r.status + '">' +
        '<span class="qc-ln">' + r.lineNo + '</span>' +
        '<span class="qc-tx">' + esc(r.text) + '</span></div>';

      if (r.status !== "ok") {
        var fileLabel = r.file ? ("file " + esc(baseName(r.file))) : "not found";
        var extra = (r.status === "dup") ? (" · duplicate " + r.count + "×") : "";
        probs += '<div class="qc-row ' + r.status + '"><span class="qc-tx">' +
          '<span class="qc-prob-file">' + fileLabel + ' · line ' + r.lineNo + extra + '</span> · ' +
          esc(r.text);
        if (r.status === "typo" && r.psdText) probs += '<span class="qc-prob-psd">PSD: ' + esc(r.psdText) + '</span>';
        probs += '</span></div>';
      }
    }
    el.qcResults.innerHTML = rows || '<div class="qc-empty">No bubble lines.</div>';
    el.qcProblems.innerHTML = probs || '<div class="qc-empty">No problems 🎉</div>';
    el.qcSummary.textContent = nOk + " ok · " + nDup + " dup · " + nTypo + " typo · " + nMissing + " missing";
    setStatus("QC done: " + nOk + " ok, " + nDup + " dup, " + nTypo + " typo, " + nMissing + " missing.");
  }

  /* ----------------- settings persistence (cep.fs) ----------------- */
  var SETTINGS_PATH = (function () {
    try { return cs.getSystemPath(SystemPath.USER_DATA) + "/kitsu-textshaper-settings.json"; }
    catch (e) { return null; }
  })();
  var _saveTimer = null;

  function saveSettings() {
    if (!SETTINGS_PATH || !window.cep || !window.cep.fs) return;
    try {
      window.cep.fs.writeFile(SETTINGS_PATH, JSON.stringify({
        shape: state.shape,
        consts: state.consts,
        useSelectionBounds: state.useSelectionBounds,
        livePreview: state.livePreview,
        resizeOnPaste: state.resizeOnPaste,
        qcInput: state.qcInput,
        qcPrefixes: state.qcPrefixes,
        qcThreshold: state.qcThreshold,
        qcBatch: state.qcBatch,
        resizeStep: state.resizeStep,
        removeTail: state.removeTail
      }));
    } catch (e) { }
  }

  function saveSettingsDebounced() {
    if (_saveTimer) clearTimeout(_saveTimer);
    _saveTimer = setTimeout(saveSettings, 400);
  }

  function loadSettings() {
    if (!SETTINGS_PATH || !window.cep || !window.cep.fs) return;
    try {
      var r = window.cep.fs.readFile(SETTINGS_PATH);
      if (!r || r.err !== 0 || !r.data) return;
      var s = JSON.parse(r.data);
      if (s.shape) state.shape = s.shape;
      if (s.consts) {
        for (var k in s.consts) {
          if (s.consts.hasOwnProperty(k) && state.consts.hasOwnProperty(k)) state.consts[k] = s.consts[k];
        }
      }
      if (typeof s.useSelectionBounds === "boolean") state.useSelectionBounds = s.useSelectionBounds;
      if (typeof s.livePreview === "boolean") state.livePreview = s.livePreview;
      if (typeof s.resizeOnPaste === "boolean") state.resizeOnPaste = s.resizeOnPaste;
      if (typeof s.qcInput === "string") state.qcInput = s.qcInput;
      if (typeof s.qcPrefixes === "string") state.qcPrefixes = s.qcPrefixes;
      if (typeof s.qcThreshold === "number") state.qcThreshold = s.qcThreshold;
      if (typeof s.qcBatch === "boolean") state.qcBatch = s.qcBatch;
      if (typeof s.resizeStep === "number") state.resizeStep = s.resizeStep;
      if (typeof s.removeTail === "number") state.removeTail = s.removeTail;
    } catch (e) { }
  }

  /* ----------------- util ----------------- */
  function clampSlider(v) { return Math.max(80, Math.min(1000, v)); }
  function countWords(t) { return String(t || "").trim().split(/\s+/).filter(Boolean).length; }
  function setStatus(msg) { el.status.textContent = msg; }

  // Pilih sumber ukuran box (selection vs bounds layer) dari hasil scan terakhir.
  function applyScanBounds() {
    if (!state._scanBounds) return;
    var b = state.useSelectionBounds ? state._scanBounds.sel : state._scanBounds.layer;
    if (b && b.width > 0 && b.height > 0) {
      state.selW = clampSlider(Math.round(b.width));
      state.selH = clampSlider(Math.round(b.height));
    }
  }

  function refreshSelSliders() {
    el.selW.value = state.selW; el.selWVal.textContent = state.selW;
    el.selH.value = state.selH; el.selHVal.textContent = state.selH;
  }

  function syncControls() {
    el.text.value = state.text;
    refreshSelSliders();
    applyConstsToUI();
    updateShapeButtons();
    el.setSelBounds.checked = state.useSelectionBounds;
    el.setLive.checked = state.livePreview;
    el.setResize.checked = state.resizeOnPaste;
    el.qcInput.value = state.qcInput;
    el.qcPrefixes.value = state.qcPrefixes;
    el.qcThreshold.value = Math.round(state.qcThreshold * 100);
    el.qcThresholdVal.textContent = state.qcThreshold.toFixed(2);
    el.qcBatch.checked = state.qcBatch;
    el.resizeStep.value = state.resizeStep;
    el.resizeStepVal.textContent = state.resizeStep + " px";
    el.removeTail.value = state.removeTail;
    el.removeTailVal.textContent = state.removeTail + " px";
  }

  /* ----------------- navigasi view ----------------- */
  function showView(name) {
    el.viewMain.hidden = (name !== "main");
    el.viewSettings.hidden = (name !== "settings");
    el.viewQc.hidden = (name !== "qc");
  }

  function wireControls() {
    el.text.addEventListener("input", function () { state.text = el.text.value; renderIfLive(); });
    el.selW.addEventListener("input", function () { state.selW = +el.selW.value; el.selWVal.textContent = state.selW; renderIfLive(); });
    el.selH.addEventListener("input", function () { state.selH = +el.selH.value; el.selHVal.textContent = state.selH; renderIfLive(); });

    var cs2 = document.querySelectorAll(".cslider");
    for (var i = 0; i < cs2.length; i++) cs2[i].addEventListener("input", onConstInput);

    el.shapeBtns.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-shape]");
      if (!b) return;
      state.shape = b.getAttribute("data-shape");
      updateShapeButtons();
      renderIfLive();
      saveSettings();
    });

    el.btnMain.addEventListener("click", onMainClick);
    el.btnCancel.addEventListener("click", cancel);
    el.btnRender.addEventListener("click", render);
    el.btnBack.addEventListener("click", function () { showView("main"); });
    el.btnReset.addEventListener("click", function () {
      state.consts = window.KitsuShaper.getDefaults();
      applyConstsToUI();
      render();
      saveSettings();
    });
    el.setSelBounds.addEventListener("change", function () {
      state.useSelectionBounds = el.setSelBounds.checked;
      applyScanBounds();
      refreshSelSliders();
      renderIfLive();
      saveSettings();
    });
    el.setLive.addEventListener("change", function () { state.livePreview = el.setLive.checked; if (state.livePreview) render(); saveSettings(); });
    el.setResize.addEventListener("change", function () { state.resizeOnPaste = el.setResize.checked; saveSettings(); });

    el.qcBack.addEventListener("click", function () { showView("main"); });
    el.qcClear.addEventListener("click", function () {
      el.qcInput.value = ""; state.qcInput = "";
      el.qcResults.innerHTML = ""; el.qcProblems.innerHTML = ""; el.qcSummary.textContent = "";
      saveSettings();
    });
    el.qcScan.addEventListener("click", qcScan);
    el.qcInput.addEventListener("input", function () { state.qcInput = el.qcInput.value; saveSettingsDebounced(); });
    el.qcPrefixes.addEventListener("input", function () { state.qcPrefixes = el.qcPrefixes.value; saveSettingsDebounced(); });
    el.qcThreshold.addEventListener("input", function () {
      state.qcThreshold = (+el.qcThreshold.value) / 100;
      el.qcThresholdVal.textContent = state.qcThreshold.toFixed(2);
      saveSettingsDebounced();
    });
    el.qcBatch.addEventListener("change", function () { state.qcBatch = el.qcBatch.checked; saveSettings(); });

    el.btnRecenter.addEventListener("click", recenter);
    el.btnResizeDown.addEventListener("click", function () { resizeFont(-1); });
    el.btnResizeUp.addEventListener("click", function () { resizeFont(1); });
    el.resizeStep.addEventListener("input", function () {
      state.resizeStep = +el.resizeStep.value;
      el.resizeStepVal.textContent = state.resizeStep + " px";
      saveSettingsDebounced();
    });
    el.removeTail.addEventListener("input", function () {
      state.removeTail = +el.removeTail.value;
      el.removeTailVal.textContent = state.removeTail + " px";
      saveSettingsDebounced();
    });
  }

  /* ----------------- flyout menu native ----------------- */
  function buildFlyout() {
    var xml =
      '<Menu>' +
      '<MenuItem Id="qc" Label="Quality Control" Enabled="true" />' +
      '<MenuItem Id="settings" Label="Settings…" Enabled="true" />' +
      '<MenuItem Label="---" />' +
      '<MenuItem Id="about" Label="About Kitsu Text Shaper" Enabled="true" />' +
      '</Menu>';
    cs.setPanelFlyoutMenu(xml);
  }

  function onFlyoutClick(event) {
    var id = event && event.data && event.data.menuId;
    if (id === "qc") showView("qc");
    else if (id === "settings") showView("settings");
    else if (id === "about") cs.evalScript('alert("Kitsu Text Shaper 1.4\\nReshape text layers (Psacs-kp v3). \\n HIDUP KITSUI!!!!")');
  }

  /* ----------------- init ----------------- */
  function init() {
    el = {
      text: $("input-text"),
      shapeBtns: $("shape-btns"),
      selW: $("input-selw"), selWVal: $("selw-val"),
      selH: $("input-selh"), selHVal: $("selh-val"),
      stage: $("stage"), metrics: $("metrics"), output: $("copy-output"),
      btnMain: $("btn-main"), btnCancel: $("btn-cancel"), btnRender: $("btn-render"),
      viewMain: $("view-main"), viewSettings: $("view-settings"), viewQc: $("view-qc"),
      btnBack: $("btn-back"), btnReset: $("btn-reset"),
      btnRecenter: $("btn-recenter"), btnResizeDown: $("btn-resize-down"), btnResizeUp: $("btn-resize-up"),
      resizeStep: $("resize-step"), resizeStepVal: $("resize-step-val"),
      removeTail: $("remove-tail"), removeTailVal: $("remove-tail-val"),
      setSelBounds: $("set-selbounds"), setLive: $("set-live"), setResize: $("set-resize"),
      qcBack: $("qc-back"), qcClear: $("qc-clear"), qcInput: $("qc-input"), qcPrefixes: $("qc-prefixes"),
      qcThreshold: $("qc-threshold"), qcThresholdVal: $("qc-threshold-val"),
      qcBatch: $("qc-batch"), qcScan: $("qc-scan"),
      qcSummary: $("qc-summary"), qcResults: $("qc-results"), qcProblems: $("qc-problems"),
      status: $("status")
    };

    applyTheme();
    loadSettings();   // pulihkan setelan tersimpan sebelum sinkron UI
    syncControls();
    wireControls();
    window.addEventListener("beforeunload", saveSettings); // flush saat panel ditutup
    buildFlyout();
    cs.addEventListener(FLYOUT_EVENT, onFlyoutClick);
    setMode("scan");
    showView("main");
    render();

    // cek host termuat (sekali, tanpa polling)
    cs.evalScript("typeof scanTextLayerInSelection === 'function' ? tsPing() : 'NO_HOST'", function (r) {
      if (r === "NO_HOST" || r === "EvalScript error." || !r) {
        setStatus("Host not loaded. Reload the extension / check host.jsx.");
      } else {
        setStatus("Make a selection on the bubble, then press Scan.");
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
