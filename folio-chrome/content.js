// Folio Night: turns pdf.js viewers dark in Folio's moods.
//
// Runs in every frame (pdf.js viewers often live in an iframe). It stays idle until it spots
// pdf.js markup (.pdfViewer, #viewerContainer, .textLayer, .canvasWrapper), then:
//   - themes the viewer chrome and the desk around the pages (content.css),
//   - recolours each page canvas with Folio's paper/ink filter (palettes.js filterSpec),
//   - finds photos on each rendered page and lays their original colours back over the
//     recoloured page, so pictures and logos aren't turned into negatives.
// It never reads text, never sends page content anywhere, and stores nothing but settings.
(() => {
  "use strict";
  if (window.__folioNight) return;
  window.__folioNight = true;

  const F = self.FolioPalettes;
  const ATTR = "data-folio-night";
  const VIEWER_SEL = ".pdfViewer, #viewerContainer, .textLayer, .canvasWrapper";
  const PAGE_SEL = ".page, [data-page-number]";
  const SKIP_SEL = ".annotationEditorLayer, .annotationLayer, .folio-photo";
  const FILTER_ID = "folio-night-filter";

  const docEl = document.documentElement;
  const host = topHost();
  let settings = F.withDefaults();
  let found = false;
  let active = false;
  let styleEl = null, svgEl = null;
  let scanQueued = false;
  const tracked = new Map();   // page canvas -> its photo-overlay state

  // ---------------------------------------------------------------- settings

  function topHost() {
    try {
      const ao = location.ancestorOrigins;
      if (ao && ao.length) {
        const h = F.hostOf(ao[ao.length - 1]);
        if (h && h !== "null") return h;
      }
    } catch (e) { /* fall through */ }
    if (window.top === window) return F.hostOf(location.href);
    try { return F.hostOf(window.top.location.href); } catch (e) { return F.hostOf(location.href); }
  }

  chrome.storage.sync.get(null, (s) => {
    settings = F.withDefaults(s);
    scan();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    chrome.storage.sync.get(null, (s) => {
      settings = F.withDefaults(s);
      apply();
    });
  });

  // ---------------------------------------------------------------- finding pdf.js

  const observer = new MutationObserver(queueScan);
  observer.observe(docEl, { childList: true, subtree: true });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", queueScan, { once: true });

  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(() => { scanQueued = false; scan(); });
  }

  function scan() {
    if (!found) {
      if (!document.querySelector(VIEWER_SEL)) return;
      found = true;
      try { chrome.runtime.sendMessage({ type: "folio-found", host }); } catch (e) { /* extension reloaded */ }
      apply();
      return;
    }
    if (!active) return;
    ensureInjected();
    markViewer();
    for (const c of pageCanvases()) track(c);
    for (const [c, st] of tracked) if (!c.isConnected) untrack(c, st);
  }

  function pageCanvases() {
    const out = [];
    for (const c of document.querySelectorAll("canvas")) {
      if (c.closest(SKIP_SEL)) continue;
      const page = c.closest(PAGE_SEL);
      if (page && (page.closest(".pdfViewer, #viewerContainer") || page.querySelector(".textLayer, .canvasWrapper"))) out.push(c);
      else if (c.closest(".canvasWrapper, #thumbnailView, .thumbnail")) out.push(c);
    }
    for (const img of document.querySelectorAll(".thumbnailImage, .canvasWrapper img")) out.push(img);
    return out;
  }

  function markViewer() {
    if (document.getElementById("outerContainer") || document.getElementById("viewerContainer") && document.getElementById("toolbarContainer")) {
      docEl.setAttribute("data-folio-viewer-doc", "");
    }
    // Custom embeds without pdf.js's own viewer classes: give the pages' container Folio's desk.
    for (const page of document.querySelectorAll(".page")) {
      if (!page.querySelector(".textLayer, .canvasWrapper")) continue;
      const box = page.parentElement;
      if (box && !box.closest(".pdfViewer, #viewerContainer") && !box.classList.contains("folio-viewer")) box.classList.add("folio-viewer");
    }
  }

  // ---------------------------------------------------------------- switching on and off

  function apply() {
    const want = found && F.isOn(settings, host);
    if (found) {
      try { chrome.runtime.sendMessage({ type: "folio-state", on: want, host }); } catch (e) { /* extension reloaded */ }
    }
    if (!want) {
      if (active) switchOff();
      return;
    }
    active = true;
    writeStyle();
    docEl.setAttribute(ATTR, settings.palette);
    scan();
    for (const [c, st] of tracked) schedule(c, st, 0);
  }

  function switchOff() {
    active = false;
    docEl.removeAttribute(ATTR);
    docEl.removeAttribute("data-folio-viewer-doc");
    for (const [c, st] of tracked) untrack(c, st);
    for (const el of document.querySelectorAll(".folio-page")) el.classList.remove("folio-page");
    for (const el of document.querySelectorAll(".folio-viewer")) el.classList.remove("folio-viewer");
    if (styleEl) styleEl.remove();
    if (svgEl) svgEl.remove();
  }

  function ensureInjected() {
    if (styleEl && !styleEl.isConnected) docEl.appendChild(styleEl);
    if (svgEl && !svgEl.isConnected) docEl.appendChild(svgEl);
    if (!docEl.hasAttribute(ATTR)) docEl.setAttribute(ATTR, settings.palette);
  }

  function writeStyle() {
    const p = F.PALETTES[settings.palette];
    const spec = F.filterSpec(p);
    const NS = "http://www.w3.org/2000/svg";
    if (!svgEl) {
      svgEl = document.createElementNS(NS, "svg");
      svgEl.setAttribute("aria-hidden", "true");
      svgEl.setAttribute("style", "position:absolute!important;width:0!important;height:0!important;overflow:hidden!important;pointer-events:none!important");
      svgEl.innerHTML =
        `<filter id="${FILTER_ID}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">` +
        `<feComponentTransfer><feFuncR type="table"/><feFuncG type="table"/><feFuncB type="table"/></feComponentTransfer>` +
        `<feColorMatrix type="matrix"/></filter>`;
    }
    for (const fn of svgEl.querySelectorAll("feFuncR, feFuncG, feFuncB")) fn.setAttribute("tableValues", spec.table);
    svgEl.querySelector("feColorMatrix").setAttribute("values", spec.matrix);

    if (!styleEl) { styleEl = document.createElement("style"); styleEl.id = "folio-night-style"; }
    // Point at this document explicitly, so a <base href> on the page can't break the reference.
    const ref = location.href.split("#")[0].replace(/["\\\n]/g, encodeURIComponent) + "#" + FILTER_ID;
    const mix = (a, b, pct) => `color-mix(in srgb, ${a} ${pct}%, ${b})`;
    styleEl.textContent = `
html[${ATTR}] {
  --folio-page: ${p.page}; --folio-ink: ${p.ink}; --folio-desk: ${p.desk};
  --folio-bg: ${p.bg}; --folio-raise: ${p.raise}; --folio-fg: ${p.fg}; --folio-fg-soft: ${mix(p.fg, p.muted, 70)};
  --folio-muted: ${p.muted}; --folio-rule: ${p.rule}; --folio-accent: ${p.accent};
  --folio-accent-soft: ${mix(p.accent, p.bg, 22)}; --folio-hover: ${mix(p.fg, p.bg, 8)};
  --folio-selection: ${mix(p.accent, "transparent", 38)};
  --folio-highlight: ${mix(p.accent, "transparent", 30)}; --folio-highlight-strong: ${mix(p.accent, "transparent", 55)};
  --folio-field: ${mix(p.accent, p.page, 10)};
  --folio-scheme: ${p.dark ? "dark" : "light"};
  --folio-photo-dim: ${spec.photoDim};
  --folio-page-shadow: ${p.dark ? "0 0 0 1px rgb(255 255 255 / .05), 0 12px 32px rgb(0 0 0 / .5)" : "0 1px 2px rgb(28 38 32 / .06), 0 8px 28px rgb(28 38 32 / .08)"};
  --folio-loading-filter: ${p.dark ? "invert(1) hue-rotate(180deg)" : "none"};
}
html[${ATTR}] .folio-page { filter: url("${ref}") !important; }`;
    ensureInjected();
  }

  // ---------------------------------------------------------------- photos keep their colours
  //
  // pdf.js paints each page into a canvas. Once a canvas has finished drawing (its content stops
  // changing), we look at it in tiles: tiles that are mostly white paper with ink are text and
  // drawings; tiles full of mid tones or strong colour are pictures. Big connected patches of
  // picture tiles get their original pixels copied onto a canvas laid over the page, so they
  // escape the recolouring (dimmed a touch on dark moods, like Folio does).

  const scratch = document.createElement("canvas");
  const thumb = document.createElement("canvas");
  thumb.width = thumb.height = 24;

  function track(c) {
    c.classList.add("folio-page");
    if (tracked.has(c) || c.tagName !== "CANVAS") return;
    const st = { timer: 0, tries: 0, fp: "", overlay: null, mo: null, ro: null };
    tracked.set(c, st);
    st.mo = new MutationObserver(() => { syncOverlay(c, st); schedule(c, st, 150); });
    st.mo.observe(c, { attributes: true, attributeFilter: ["width", "height", "style", "hidden"] });
    st.ro = new ResizeObserver(() => syncOverlay(c, st));
    st.ro.observe(c);
    schedule(c, st, 150);
  }

  function untrack(c, st) {
    clearTimeout(st.timer);
    if (st.mo) st.mo.disconnect();
    if (st.ro) st.ro.disconnect();
    if (st.overlay) st.overlay.remove();
    tracked.delete(c);
  }

  function schedule(c, st, delay) {
    clearTimeout(st.timer);
    st.tries = 0;
    st.fp = "";
    st.timer = setTimeout(() => settle(c, st), delay);
  }

  // Wait for pdf.js to finish painting: two identical tiny thumbnails in a row.
  function settle(c, st) {
    if (!active || !c.isConnected) return;
    if (!settings.photos) { removeOverlay(st); return; }
    if (c.width < 64 || c.height < 64) { st.timer = setTimeout(() => settle(c, st), 400); return; }
    let fp = "";
    try {
      const t = thumb.getContext("2d", { willReadFrequently: true });
      t.clearRect(0, 0, 24, 24);
      t.drawImage(c, 0, 0, 24, 24);
      fp = Array.prototype.join.call(t.getImageData(0, 0, 24, 24).data, ",");
    } catch (e) { return; }
    if (fp === st.fp || ++st.tries > 30) { findPhotos(c, st); return; }
    st.fp = fp;
    st.timer = setTimeout(() => settle(c, st), 300);
  }

  function findPhotos(c, st) {
    const W0 = c.width, H0 = c.height;
    const shrink = Math.min(1, Math.sqrt(9e6 / (W0 * H0)));
    const W = Math.max(1, Math.round(W0 * shrink)), H = Math.max(1, Math.round(H0 * shrink));
    let data;
    try {
      scratch.width = W; scratch.height = H;
      const ctx = scratch.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(c, 0, 0, W, H);
      data = ctx.getImageData(0, 0, W, H).data;
    } catch (e) { return; }
    const cssW = c.getBoundingClientRect().width || W;
    const T = Math.max(12, Math.round(24 * W / cssW));       // ~24 CSS px tiles
    const boxes = photoBoxes(data, W, H, T).map((b) => b.map((v) => Math.round(v / shrink)));
    scratch.width = scratch.height = 0;
    drawOverlay(c, st, boxes);
  }

  // Pixel kinds: paper (light and nearly grey), colour (clearly coloured), mid (greys), dark (ink).
  function kind(d, i) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const y = (r * 54 + g * 183 + b * 19) >> 8, ch = max - min;
    if (ch >= 48) return 1;            // colour
    if (y > 200 && ch < 40) return 0;  // paper
    if (y < 60) return 3;              // dark ink
    return 2;                          // mid tone
  }

  function photoBoxes(d, W, H, T) {
    const cols = Math.ceil(W / T), rows = Math.ceil(H / T);
    const grid = new Uint8Array(cols * rows);
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        let n = 0, paper = 0, pic = 0;
        const y1 = Math.min(H, (ty + 1) * T), x1 = Math.min(W, (tx + 1) * T);
        for (let y = ty * T; y < y1; y += 2) {
          for (let x = tx * T, i = (y * W + x) * 4; x < x1; x += 2, i += 8) {
            const k = kind(d, i);
            if (k === 0) paper++; else if (k !== 3) pic++;
            n++;
          }
        }
        if (n && paper / n < 0.5 && pic / n > 0.3) grid[ty * cols + tx] = 1;
      }
    }
    // Connected patches of picture tiles.
    const seen = new Uint8Array(cols * rows), out = [];
    for (let s = 0; s < grid.length; s++) {
      if (!grid[s] || seen[s]) continue;
      let x0 = cols, y0 = rows, x1 = 0, y1 = 0, count = 0;
      const stack = [s]; seen[s] = 1;
      while (stack.length) {
        const q = stack.pop(), qx = q % cols, qy = (q / cols) | 0;
        count++;
        if (qx < x0) x0 = qx; if (qx > x1) x1 = qx; if (qy < y0) y0 = qy; if (qy > y1) y1 = qy;
        for (const [nx, ny] of [[qx - 1, qy], [qx + 1, qy], [qx, qy - 1], [qx, qy + 1]]) {
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const nq = ny * cols + nx;
          if (grid[nq] && !seen[nq]) { seen[nq] = 1; stack.push(nq); }
        }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (bw < 3 || bh < 3 || count / (bw * bh) < 0.45) continue;   // lines of highlighted text, rules
      const box = refine(d, W, H, T, [x0 * T, y0 * T, Math.min(W, (x1 + 1) * T), Math.min(H, (y1 + 1) * T)]);
      if (box && !looksLikePaper(d, W, box)) out.push(box);
    }
    return out;
  }

  // Snap a tile-aligned box to the picture's real edges.
  function refine(d, W, H, T, [x0, y0, x1, y1]) {
    const paperRow = (y, a, b) => { let n = 0, p = 0; for (let x = a, i = (y * W + a) * 4; x < b; x += 2, i += 8) { n++; if (kind(d, i) === 0) p++; } return n ? p / n : 1; };
    const paperCol = (x, a, b) => { let n = 0, p = 0; for (let y = a; y < b; y += 2) { n++; if (kind(d, (y * W + x) * 4) === 0) p++; } return n ? p / n : 1; };
    for (let k = 0; k < T && y0 > 0 && paperRow(y0 - 1, x0, x1) < 0.6; k++) y0--;
    for (let k = 0; k < T && y1 < H && paperRow(y1, x0, x1) < 0.6; k++) y1++;
    for (let k = 0; k < T && x0 > 0 && paperCol(x0 - 1, y0, y1) < 0.6; k++) x0--;
    for (let k = 0; k < T && x1 < W && paperCol(x1, y0, y1) < 0.6; k++) x1++;
    while (y1 - y0 > 4 && paperRow(y0, x0, x1) > 0.9) y0++;
    while (y1 - y0 > 4 && paperRow(y1 - 1, x0, x1) > 0.9) y1--;
    while (x1 - x0 > 4 && paperCol(x0, y0, y1) > 0.9) x0++;
    while (x1 - x0 > 4 && paperCol(x1 - 1, y0, y1) > 0.9) x1--;
    return x1 - x0 > 8 && y1 - y0 > 8 ? [x0, y0, x1, y1] : null;
  }

  // A big, even, colourless background is a scanned page, not a photo: let it be recoloured.
  function looksLikePaper(d, W, [x0, y0, x1, y1]) {
    const bins = new Uint32Array(16);
    let n = 0, chroma = 0;
    const step = Math.max(2, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 6000)));
    for (let y = y0; y < y1; y += step) {
      for (let x = x0, i = (y * W + x) * 4; x < x1; x += step, i += step * 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
        bins[((r * 54 + g * 183 + b * 19) >> 8) >> 4]++;
        chroma += max - min;
        n++;
      }
    }
    if (!n) return true;
    let top = 0;
    for (let i = 0; i < 16; i++) top = Math.max(top, bins[i] + (bins[i + 1] || 0));
    return chroma / n < 18 && top / n > 0.6;
  }

  function drawOverlay(c, st, boxes) {
    if (!boxes.length) { removeOverlay(st); return; }
    let ov = st.overlay;
    if (!ov) {
      ov = st.overlay = document.createElement("canvas");
      ov.className = "folio-photo";
      ov.setAttribute("aria-hidden", "true");
    }
    if (ov.previousSibling !== c) c.after(ov);
    ov.width = c.width; ov.height = c.height;
    const ctx = ov.getContext("2d");
    ctx.clearRect(0, 0, ov.width, ov.height);
    for (const [x0, y0, x1, y1] of boxes) ctx.drawImage(c, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    syncOverlay(c, st);
  }

  function removeOverlay(st) {
    if (st.overlay) { st.overlay.remove(); st.overlay = null; }
  }

  function syncOverlay(c, st) {
    const ov = st.overlay;
    if (!ov) return;
    if (c.width !== ov.width || c.height !== ov.height) { ov.hidden = true; return; }  // stale until re-found
    const cs = c.style;
    ov.hidden = c.hidden || cs.display === "none" || cs.visibility === "hidden";
    ov.style.left = c.offsetLeft + "px";
    ov.style.top = c.offsetTop + "px";
    ov.style.width = c.offsetWidth + "px";
    ov.style.height = c.offsetHeight + "px";
    ov.style.transform = cs.transform;
    ov.style.transformOrigin = cs.transformOrigin;
  }

  // Settings changes for the "keep photos" switch arrive through apply(); re-run every page then.
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.photos && active) for (const [c, st] of tracked) schedule(c, st, 0);
  });
})();
