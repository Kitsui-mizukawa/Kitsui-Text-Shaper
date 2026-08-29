#!/usr/bin/env node
/* =====================================================================
 * build.js — Kitsu Text Shaper build (gaya TypeR).
 * Sumber (root) → dist/ : extension CEP mandiri, siap symlink / pack .zxp.
 *  - Bundle js/CSInterface,shaper,preview,main → dist/index.js (minify via terser).
 *  - Konkatenasi host/jam/*-min + host/textshaper.jsxinc → dist/host/host.jsx (BOM-strip).
 *  - index.html (4 <script> → 1 bundle, minify), css/style.css (minify), CSXS, icon, .debug.
 * Flag: --no-min (lewati minify), --host-only (host.jsx saja, regen cepat).
 * Tanpa terser pun jalan (fallback: concat tanpa minify).
 * ===================================================================== */
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const DIST = path.join(ROOT, "dist");
const args = process.argv.slice(2);
const NO_MIN = args.indexOf("--no-min") !== -1;
const HOST_ONLY = args.indexOf("--host-only") !== -1;

let terser = null;
if (!NO_MIN) { try { terser = require("terser"); } catch (e) { /* optional */ } }

function read(p) { return fs.readFileSync(p, "utf8"); }
function stripBom(s) { return s.replace(/^﻿/, ""); }
function write(p, c) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); }
function copy(src, dst) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); }
function rmrf(p) { if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true }); }

function minifyCss(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").replace(/\s*([{}:;,])\s*/g, "$1").trim();
}
function minifyHtml(s) {
  return s.replace(/<!--[\s\S]*?-->/g, "").replace(/\n\s*\n/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
}

// ---- host.jsx (konkatenasi jam + kode host, BOM-strip) ----
function buildHost() {
  const order = ["jamActions", "jamEngine", "jamHelpers", "jamJSON", "jamText", "jamStyles", "jamUtils"];
  let out = "// GENERATED FILE — do not edit. Source: host/textshaper.jsxinc + host/jam/*-min.jsxinc\n";
  for (const n of order) {
    out += "\n/* ===== " + n + " ===== */\n" + stripBom(read(path.join(ROOT, "host/jam", n + "-min.jsxinc"))) + "\n";
  }
  out += "\n/* ===== textshaper ===== */\n" + stripBom(read(path.join(ROOT, "host/textshaper.jsxinc"))) + "\n";
  write(path.join(DIST, "host/host.jsx"), out);
}

// ---- index.js (bundle panel JS) ----
async function buildJs() {
  const files = ["js/CSInterface.js", "js/shaper.js", "js/preview.js", "js/qc.js", "js/main.js"];
  let code = files.map(f => "/* " + f + " */\n" + read(path.join(ROOT, f))).join("\n;\n");
  if (terser) {
    const r = await terser.minify(code, {
      compress: true,
      mangle: { toplevel: false }, // jaga global (CSInterface, SystemPath, KitsuShaper…)
      format: { comments: false }
    });
    if (r && r.code) code = r.code;
    else console.warn("  ! terser gagal, pakai concat:", r && r.error);
  }
  write(path.join(DIST, "index.js"), code);
  return !!terser;
}

// ---- index.html (4 <script> → 1 bundle) ----
function buildHtml() {
  let html = read(path.join(ROOT, "index.html"));
  html = html.replace(
    /[ \t]*<script src="js\/CSInterface\.js"><\/script>[\s\S]*?<script src="js\/main\.js"><\/script>/,
    '  <script src="index.js"></script>'
  );
  write(path.join(DIST, "index.html"), minifyHtml(html));
}

function buildCss() {
  write(path.join(DIST, "css/style.css"), minifyCss(read(path.join(ROOT, "css/style.css"))));
}

function copyAssets() {
  copy(path.join(ROOT, "CSXS/manifest.xml"), path.join(DIST, "CSXS/manifest.xml"));
  if (fs.existsSync(path.join(ROOT, ".debug"))) copy(path.join(ROOT, ".debug"), path.join(DIST, ".debug"));
  if (fs.existsSync(path.join(ROOT, "INSTALL.txt"))) copy(path.join(ROOT, "INSTALL.txt"), path.join(DIST, "INSTALL.txt"));
  for (const f of fs.readdirSync(path.join(ROOT, "icon"))) copy(path.join(ROOT, "icon", f), path.join(DIST, "icon", f));
}

(async function main() {
  if (HOST_ONLY) {
    buildHost();
    console.log("host.jsx → dist/host/host.jsx");
    return;
  }
  console.log("Cleaning dist/…");
  rmrf(DIST);
  const min = await buildJs();
  buildHost();
  buildHtml();
  buildCss();
  copyAssets();
  console.log("Build → dist/  (JS " + (min ? "minified via terser" : "concatenated; `npm i` for terser to minify") + ")");
})().catch(e => { console.error(e); process.exit(1); });
