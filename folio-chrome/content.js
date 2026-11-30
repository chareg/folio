// Folio Night: reads pdf.js viewers, and optionally whole websites, in Folio's moods.
//
// Runs in every frame (pdf.js viewers often live in an iframe).
//
// PDF mode stays idle until it spots pdf.js markup (.pdfViewer, #viewerContainer, .textLayer,
// .canvasWrapper), then:
//   - themes the viewer chrome and the desk around the pages (content.css),
//   - recolours each page canvas with Folio's paper/ink filter (palettes.js filterSpec),
//   - finds photos on each rendered page and lays their original colours back over the
//     recoloured page, so pictures and logos aren't turned into negatives.
//
// Whole-site mode (per site, off by default) puts Folio's paper/ink mapping on the whole page
// as one GPU filter, then undoes it on photos, video, big canvases and iframes, so they keep
// their own colours. Pages that are already dark are left alone. pdf.js viewers inside such a
// page are lifted out of the page filter and keep their own PDF treatment, so nothing is
// recoloured twice. Frames: only one document ever recolours a given pixel. A frame asks its
// parent whether the parent's filter already covers it; if so it doesn't add its own (it only
// keeps its photos and dark bars, and a pdf.js viewer or an already-dark frame lifts the parent's
// filter off itself). Otherwise it themes itself.
//
// It never reads text, never sends page content anywhere, and stores nothing but settings.
(() => {
  "use strict";
  if (window.__folioNight) return;
  window.__folioNight = true;

  const F = self.FolioPalettes;
  const ATTR = "data-folio-night";        // PDF mode is on in this document
  const PAGE_ATTR = "data-folio-page";    // whole-site mode is on in this document
  const VIEWER_SEL = ".pdfViewer, #viewerContainer, .textLayer, .canvasWrapper";
  const PAGE_SEL = ".page, [data-page-number]";
  const SKIP_SEL = ".annotationEditorLayer, .annotationLayer, .folio-photo";
  const FILTER_ID = "folio-night-filter";
  const MEDIA_MIN = 64;                   // smaller pictures are icons: let them flip with the text

  const docEl = document.documentElement;
  const host = topHost();
  let settings = null;
  let found = false;          // this document has a pdf.js viewer
  let active = false;         // PDF mode is on
  let pageOn = false;         // whole-site mode is on
  let alreadyDark = false;    // the site has its own dark look: whole-site mode stays out of the way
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
    apply();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    chrome.storage.sync.get(null, (s) => {
      settings = F.withDefaults(s);
      apply();
      if (changes.photos && active) for (const [c, st] of tracked) schedule(c, st, 0);
    });
  });

  // ---------------------------------------------------------------- watching the page

  const observer = new MutationObserver((records) => {
    if (pageOn) for (const r of records) for (const n of r.addedNodes) {
      if (n.nodeType !== 1) continue;
      pendingMedia.push(n);
      if (splitEls.has(r.target)) paintChild(n);   // before it's ever drawn unthemed
    }
    queueScan();
  });
  observer.observe(docEl, { childList: true, subtree: true });
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => { checkDark(); queueScan(); }, { once: true });
  }
  window.addEventListener("load", () => { checkDark(); queueScan(); }, { once: true });
  // Pictures only know their size once loaded; sort each one as it arrives.
  document.addEventListener("load", (e) => { if (pageOn && e.target.tagName === "IMG") classifyMedia(e.target); }, true);

  // Canvases that repaint in place (an editor as you type) don't change any attribute; look at
  // the visible ones every couple of seconds and re-check those whose picture changed.
  setInterval(() => {
    if (pageOn) updateSplit();
    if (!active && !pageOn) return;
    for (const [c, st] of tracked) {
      if (!st.doneFp || document.hidden) continue;
      const r = c.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
      try {
        const t = thumb.getContext("2d", { willReadFrequently: true });
        t.clearRect(0, 0, 24, 24);
        t.drawImage(c, 0, 0, 24, 24);
        if (Array.prototype.join.call(t.getImageData(0, 0, 24, 24).data, ",") !== st.doneFp) { st.doneFp = ""; schedule(c, st, 0); }
      } catch (e) { /* unreadable canvas */ }
    }
  }, 2000);

  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(() => { scanQueued = false; scan(); });
  }

  function scan() {
    if (!settings) return;
    if (!found && document.querySelector(VIEWER_SEL)) {
      found = true;
      markViewer();
      try { chrome.runtime.sendMessage({ type: "folio-found", host }); } catch (e) { /* extension reloaded */ }
      apply();
      return;
    }
    if (active || pageOn) ensureInjected();
    if (pageOn) scanMedia();
    for (const [c, st] of tracked) if (!c.isConnected) untrack(c, st);
    if (!active) return;
    markViewer();
    for (const c of pageCanvases()) track(c);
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

  function isViewerDoc() {
    return !!(document.getElementById("outerContainer") || document.getElementById("viewerContainer") && document.getElementById("toolbarContainer"));
  }

  function markViewer() {
    if (isViewerDoc()) docEl.setAttribute("data-folio-viewer-doc", "");
    // Custom embeds without pdf.js's own viewer classes: give the pages' container Folio's desk.
    for (const page of document.querySelectorAll(".page")) {
      if (!page.querySelector(".textLayer, .canvasWrapper")) continue;
      const box = page.parentElement;
      if (box && !box.closest(".pdfViewer, #viewerContainer") && !box.classList.contains("folio-viewer")) box.classList.add("folio-viewer");
    }
  }

  // ---------------------------------------------------------------- whole-site mode: media

  // Which elements keep their own colours under the page filter. Videos, iframes and plugins
  // always do; pictures and canvases only when they're big enough to be photos rather than icons.
  // CSS background photos count too (hero banners, avatars, cards).
  let pendingMedia = [];
  let mediaScanned = false;

  function scanMedia() {
    let roots;
    if (!mediaScanned) { mediaScanned = true; roots = [document.body || docEl]; pendingMedia = []; }
    else { roots = pendingMedia; pendingMedia = []; }
    let budget = 6000;
    for (const root of roots) {
      if (!root.isConnected) continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let el = root; el && budget > 0; el = walker.nextNode(), budget--) classifyMedia(el);
    }
  }

  function classifyMedia(el) {
    const tag = el.tagName;
    // Split ancestors are recoloured by hand (see updateSplit); never treat them as pictures or bars.
    if (splitEls.has(el)) { el.classList.remove("folio-media", "folio-keep"); return; }
    let keep = false;
    if (tag === "IFRAME" || tag === "FRAME") return;   // frames sort themselves out (see the frame handshake)
    if (tag === "VIDEO" || tag === "EMBED" || tag === "OBJECT") keep = true;
    else if (tag === "CANVAS") {
      if (el.classList.contains("folio-photo") || el.classList.contains("folio-page") || el.closest(".pdfViewer, #viewerContainer, .folio-viewer, .canvasWrapper")) return;
      if (bigEnough(el)) track(el, "page");
      return;
    } else if (tag === "IMG" || tag === "PICTURE" || tag === "image") {
      if (tag === "PICTURE") return;   // its <img> decides
      keep = bigEnough(el);
    } else if (el.namespaceURI === "http://www.w3.org/1999/xhtml") {
      const cs = getComputedStyle(el);
      const bg = cs.backgroundImage;
      keep = bg !== "none" && bg.indexOf("url(") !== -1 && bigEnough(el);
      // Bars, banners and buttons the site already paints dark or in a deep brand colour would
      // flip into glaring light blocks; they keep their own colours (and their text) instead.
      const dark = !keep && darkFill(cs.backgroundColor) && el.offsetWidth >= 24 && el.offsetHeight >= 20 && el !== document.body;
      if (dark) el.classList.add("folio-keep");
      else if (el.classList.contains("folio-keep")) el.classList.remove("folio-keep");
    }
    if (keep) el.classList.add("folio-media");
    else if (el.classList && el.classList.contains("folio-media")) el.classList.remove("folio-media");
  }

  function darkFill(c) {
    const m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?/.exec(c);
    if (!m || (m[4] !== undefined && parseFloat(m[4]) < 0.8)) return false;
    const r = +m[1], g = +m[2], b = +m[3];
    const lum = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255, chroma = Math.max(r, g, b) - Math.min(r, g, b);
    return lum < 0.25 || (chroma > 60 && lum < 0.5);
  }

  function bigEnough(el) {
    const w = el.offsetWidth || el.width || el.naturalWidth || 0;
    const h = el.offsetHeight || el.height || el.naturalHeight || 0;
    return w >= MEDIA_MIN && h >= MEDIA_MIN;
  }

  // A site with its own dark look doesn't need us. Look at what's actually behind the middle of
  // the screen and at the page background; if it's dark, whole-site mode steps aside.
  function checkDark() {
    if (!document.body) return;
    const bgOf = (el) => {
      for (; el && el.nodeType === 1; el = el.parentElement) {
        const c = getComputedStyle(el).backgroundColor;
        const m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?/.exec(c);
        if (m && (m[4] === undefined || parseFloat(m[4]) > 0.5)) return [+m[1], +m[2], +m[3]];
      }
      return [255, 255, 255];
    };
    const lum = ([r, g, b]) => (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255;
    const mid = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    updateSplit();
    const was = alreadyDark;
    alreadyDark = lum(bgOf(mid && mid.closest("body") ? mid : document.body)) < 0.35 && lum(bgOf(document.body)) < 0.5;
    if (was !== alreadyDark) apply();
  }

  // Where the page filter goes. One filter on <html> is cheapest and keeps fixed headers fixed,
  // but Chrome's mouse wheel gets stuck on panels that scroll inside a filtered element (Google
  // Docs' editor, Gmail's lists, chat panes). So when a page has big inner scrolling panels, the
  // filter "splits": the panels and their ancestors stay unfiltered (their own backgrounds are
  // recoloured to match), and every other child of them gets the filter instead. Wheel
  // scrolling then never crosses a filter.
  let splitEls = new Set();
  const origBg = new WeakMap();
  const SKIP_TAGS = /^(SCRIPT|STYLE|LINK|META|TEMPLATE|NOSCRIPT|TITLE|HEAD|BASE)$/;

  function findScrollers() {
    const out = new Set(), area = innerWidth * innerHeight;
    for (const fx of [0.2, 0.5, 0.8]) for (const fy of [0.25, 0.5, 0.8]) {
      for (let el = document.elementFromPoint(innerWidth * fx, innerHeight * fy); el && el !== document.body && el !== docEl; el = el.parentElement) {
        if (out.has(el)) break;
        const cs = getComputedStyle(el);
        if (!/(auto|scroll|overlay)/.test(cs.overflowY + " " + cs.overflowX)) continue;
        if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) continue;
        if (el.clientWidth * el.clientHeight >= area * 0.12) out.add(el);
      }
    }
    return [...out];
  }

  function paintChild(c) {
    if (c.nodeType !== 1 || SKIP_TAGS.test(c.tagName) || c === styleEl || c === svgEl || splitEls.has(c)) return;
    c.classList.add("folio-paint");
  }

  function mapColor(css) {
    const m = /rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+))?/.exec(css || "");
    if (!m) return null;
    const a = m[4] === undefined ? 1 : parseFloat(m[4]);
    if (a < 0.05) return null;
    const M = F.filterSpec(F.PALETTES[settings.palette]).matrix.split(/\s+/).map(Number);
    const c = [+m[1] / 255, +m[2] / 255, +m[3] / 255];
    const o = [0, 1, 2].map((r) => Math.round(255 * Math.min(1, Math.max(0, M[r * 5] * c[0] + M[r * 5 + 1] * c[1] + M[r * 5 + 2] * c[2] + M[r * 5 + 4]))));
    return `rgb(${o.join(" ")} / ${a})`;
  }

  function updateSplit() {
    if (!pageOn || !document.body) return;
    if (liftedSelf || parentCovers) {
      if (splitEls.size) clearSplit();
      docEl.setAttribute("data-folio-target", liftedSelf ? "lifted" : "covered");
      return;
    }
    const scrollers = findScrollers();
    const next = new Set();
    for (const sc of scrollers) for (let e = sc; e && e.nodeType === 1; e = e.parentElement) next.add(e);
    for (const e of splitEls) {
      if (next.has(e)) continue;
      e.classList.remove("folio-split");
      e.style.removeProperty("--folio-split-bg");
      for (const c of e.children) c.classList.remove("folio-paint");
    }
    splitEls = next;
    const target = next.size ? "split" : "html";
    if (docEl.getAttribute("data-folio-target") !== target) { docEl.setAttribute("data-folio-target", target); setTimeout(answerChildren, 0); }
    for (const e of next) {
      if (!origBg.has(e)) origBg.set(e, getComputedStyle(e).backgroundColor);
      e.classList.add("folio-split");
      e.classList.remove("folio-media", "folio-keep");
      const bg = mapColor(origBg.get(e));
      if (bg) e.style.setProperty("--folio-split-bg", bg); else e.style.removeProperty("--folio-split-bg");
      for (const c of e.children) { if (next.has(c)) c.classList.remove("folio-paint"); else paintChild(c); }
    }
  }

  function clearSplit() {
    for (const e of splitEls) {
      e.classList.remove("folio-split");
      e.style.removeProperty("--folio-split-bg");
      for (const c of e.children) c.classList.remove("folio-paint");
    }
    splitEls = new Set();
    docEl.removeAttribute("data-folio-target");
  }

  // ---------------------------------------------------------------- frames
  //
  // A filter on a document also recolours every frame inside it. So a frame asks its parent
  // "do you cover me?" and only themes itself when the answer is no (or nobody answers).

  const MSG = "folio-night-v1";
  const isTop = window.top === window;
  let parentCovers = isTop ? false : null;   // null: not asked yet / waiting
  let liftedSelf = false;
  let asked = false;
  const children = new Map();                 // child window -> its frame element

  function askParent() {
    if (asked) return;
    asked = true;
    try { window.parent.postMessage({ folio: MSG, type: "hello" }, "*"); } catch (e) { /* no parent */ }
    // No answer: the parent isn't themed by Folio (or can't hear us), so we theme ourselves.
    setTimeout(() => { if (parentCovers === null) { parentCovers = false; apply(); } }, 700);
  }

  window.addEventListener("message", (e) => {
    const d = e.data;
    if (!d || d.folio !== MSG) return;
    if (d.type === "hello") {
      for (const f of document.querySelectorAll("iframe, frame")) {
        if (f.contentWindow === e.source) { children.set(e.source, f); answerChild(e.source, f); break; }
      }
    } else if (d.type === "cover" && e.source === window.parent && !isTop) {
      if (parentCovers === !!d.covered) return;
      parentCovers = !!d.covered;
      apply();
    }
  });

  // We cover a child frame when our page filter is on over it (not inside a part we lift off).
  function answerChild(win, frame) {
    if (!settings) return;   // we'll answer once our settings arrive (apply calls answerChildren)
    const covered = pageOn && !liftedSelf && (parentCovers || docEl.getAttribute("data-folio-target") === "html" || !!frame.closest(".folio-paint")) &&
      !frame.closest("#viewerContainer, .pdfViewer, .folio-viewer, .folio-keep, .folio-media");
    try { win.postMessage({ folio: MSG, type: "cover", covered }, "*"); } catch (e) { /* frame gone */ }
  }

  function answerChildren() {
    for (const [win, f] of children) { if (f.isConnected) answerChild(win, f); else children.delete(win); }
  }

  // ---------------------------------------------------------------- switching on and off

  function apply() {
    if (!settings) return;
    const on = F.isOn(settings, host);
    const wantPdf = found && on;
    const whole = on && !!settings.whole[host];
    if (whole && parentCovers === null) { askParent(); if (parentCovers === null) return; }
    // A full pdf.js viewer document gets the PDF treatment instead of the page filter. Inside a
    // frame the parent's filter covers, it (and an already-dark frame) lifts that filter off.
    const lifted = whole && parentCovers === true && ((found && isViewerDoc()) || alreadyDark);
    const wantPage = lifted || (whole && !alreadyDark && !(found && isViewerDoc()));
    if (found || settings.whole[host]) {
      try { chrome.runtime.sendMessage({ type: "folio-state", on: wantPdf || wantPage || (on && !found && !!settings.whole[host]), host, found }); } catch (e) { /* extension reloaded */ }
    }
    if (!wantPdf && active) switchOffPdf();
    if (!wantPage && pageOn) switchOffPage();
    if (!wantPdf && !wantPage) { removeInjected(); answerChildren(); return; }
    writeStyle();
    liftedSelf = lifted;
    if (wantPage && !pageOn) { pageOn = true; mediaScanned = false; docEl.setAttribute(PAGE_ATTR, settings.palette); }
    if (pageOn) { docEl.setAttribute(PAGE_ATTR, settings.palette); updateSplit(); }
    answerChildren();
    if (wantPdf) {
      active = true;
      docEl.setAttribute(ATTR, settings.palette);
      for (const [c, st] of tracked) schedule(c, st, 0);
    }
    scan();
  }

  function switchOffPdf() {
    active = false;
    docEl.removeAttribute(ATTR);
    docEl.removeAttribute("data-folio-viewer-doc");
    for (const [c, st] of tracked) if (st.kind === "pdf") untrack(c, st);
    for (const el of document.querySelectorAll(".folio-page")) el.classList.remove("folio-page");
    for (const el of document.querySelectorAll(".folio-viewer")) el.classList.remove("folio-viewer");
  }

  function switchOffPage() {
    pageOn = false;
    docEl.removeAttribute(PAGE_ATTR);
    clearSplit();
    for (const [c, st] of tracked) if (st.kind === "page") untrack(c, st);
    for (const el of document.querySelectorAll(".folio-media, .folio-keep")) el.classList.remove("folio-media", "folio-keep");
  }

  function removeInjected() {
    if (styleEl) styleEl.remove();
    if (svgEl) svgEl.remove();
  }

  function ensureInjected() {
    if (styleEl && !styleEl.isConnected) docEl.appendChild(styleEl);
    if (svgEl && !svgEl.isConnected) docEl.appendChild(svgEl);
    if (active && !docEl.hasAttribute(ATTR)) docEl.setAttribute(ATTR, settings.palette);
    if (pageOn && !docEl.hasAttribute(PAGE_ATTR)) docEl.setAttribute(PAGE_ATTR, settings.palette);
  }

  function writeStyle() {
    const p = F.PALETTES[settings.palette];
    const spec = F.filterSpec(p);
    const NS = "http://www.w3.org/2000/svg";
    if (!svgEl) {
      svgEl = document.createElementNS(NS, "svg");
      svgEl.setAttribute("aria-hidden", "true");
      svgEl.setAttribute("style", "position:absolute!important;width:0!important;height:0!important;overflow:hidden!important;pointer-events:none!important");
      const f = (id, inner) => `<filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">${inner}</filter>`;
      svgEl.innerHTML =
        f(FILTER_ID, `<feComponentTransfer><feFuncR type="table"/><feFuncG type="table"/><feFuncB type="table"/></feComponentTransfer><feColorMatrix type="matrix" class="pdf"/>`) +
        f("folio-page-filter", `<feColorMatrix type="matrix" class="page"/>`) +
        f("folio-media-filter", `<feColorMatrix type="matrix" class="media"/>`) +
        f("folio-lift-filter", `<feColorMatrix type="matrix" class="lift"/>`);
    }
    for (const fn of svgEl.querySelectorAll("feFuncR, feFuncG, feFuncB")) fn.setAttribute("tableValues", spec.table);
    svgEl.querySelector(".pdf").setAttribute("values", spec.matrix);
    svgEl.querySelector(".page").setAttribute("values", spec.matrix);
    svgEl.querySelector(".media").setAttribute("values", F.inverseMatrix(spec.matrix, spec.photoDim));
    svgEl.querySelector(".lift").setAttribute("values", F.inverseMatrix(spec.matrix, 1));

    if (!styleEl) { styleEl = document.createElement("style"); styleEl.id = "folio-night-style"; }
    // Point at this document explicitly, so a <base href> on the page can't break the reference.
    const base = location.href.split("#")[0].replace(/["\\\n]/g, encodeURIComponent) + "#";
    const ref = base + FILTER_ID;
    const mix = (a, b, pct) => `color-mix(in srgb, ${a} ${pct}%, ${b})`;
    const VIEWERS = "#viewerContainer, .pdfViewer, .folio-viewer";
    // "Under the page filter": the whole page, or inside a filtered child when the filter is split.
    const CTX = `:is(html[${PAGE_ATTR}]:is([data-folio-target="html"], [data-folio-target="covered"]), html[${PAGE_ATTR}] .folio-paint)`;
    // The colour to paint inside the page filter so it comes out as `hex` on screen.
    const lift = F.inverseMatrix(spec.matrix, 1).split(/\s+/).map(Number);
    const pre = (hex) => {
      const c = F.hexToRgb(hex).map((v) => v / 255);
      const o = [0, 1, 2].map((r) => Math.round(255 * Math.min(1, Math.max(0, lift[r * 5] * c[0] + lift[r * 5 + 1] * c[1] + lift[r * 5 + 2] * c[2] + lift[r * 5 + 4]))));
      return `rgb(${o.join(" ")})`;
    };
    styleEl.textContent = `
html[${ATTR}], html[${PAGE_ATTR}] {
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
html[${ATTR}] .folio-page { filter: url("${ref}") !important; }

/* Whole-site mode: the page is painted on white and recoloured as one; the window's scrollbar
   sits outside the filter, so it gets Folio's colours directly. */
html[${PAGE_ATTR}] { scrollbar-color: ${p.dark ? `${p.rule} ${p.desk}` : "auto"}; }
html[${PAGE_ATTR}][data-folio-target="html"] {
  filter: url("${base}folio-page-filter") !important;
  background-color: #fff !important;
}
html[${PAGE_ATTR}][data-folio-target="split"] { background-color: var(--folio-split-bg, ${p.page}) !important; }
html[${PAGE_ATTR}] .folio-split { background-color: var(--folio-split-bg) !important; scrollbar-color: ${p.dark ? `${p.rule} ${p.desk}` : "auto"} !important; }
html[${PAGE_ATTR}] .folio-paint:not(.folio-media, .folio-keep, ${VIEWERS}) { filter: url("${base}folio-page-filter") !important; }
${CTX} * { scrollbar-color: ${pre(p.rule)} ${pre(p.desk)}; }
${CTX} .folio-media:not(.folio-paint):not(:is(${VIEWERS}, .folio-keep) *) { filter: url("${base}folio-media-filter") !important; }
${CTX} .folio-keep:not(.folio-paint):not(:is(${VIEWERS}, .folio-keep) *) { filter: url("${base}folio-lift-filter") !important; }
${CTX} canvas.folio-photo:not(:is(${VIEWERS}, .folio-keep) *) { filter: url("${base}folio-media-filter") !important; }
html[${PAGE_ATTR}][data-folio-target="lifted"] { filter: url("${base}folio-lift-filter") !important; }
${CTX} :is(${VIEWERS}):not(.folio-paint):not(:is(${VIEWERS}) *) { filter: url("${base}folio-lift-filter") !important; }`;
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

  // kind "pdf": a pdf.js page (PDF mode). kind "page": any other big canvas under whole-site
  // mode, which may be a document drawn on canvas (Google Docs) or a picture, chart or map.
  function track(c, kind = "pdf") {
    if (kind === "pdf") c.classList.add("folio-page");
    if (c.tagName !== "CANVAS") return;
    const old = tracked.get(c);
    if (old && old.kind === kind) return;
    if (old) untrack(c, old);
    const st = { kind, timer: 0, tries: 0, fp: "", doneFp: "", overlay: null, mo: null, ro: null };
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
    if (!c.isConnected || !(st.kind === "pdf" ? active : pageOn)) return;
    if (!settings.photos && st.kind === "pdf") { removeOverlay(st); return; }
    if (c.width < 64 || c.height < 64) { st.timer = setTimeout(() => settle(c, st), 400); return; }
    let fp = "";
    try {
      const t = thumb.getContext("2d", { willReadFrequently: true });
      t.clearRect(0, 0, 24, 24);
      t.drawImage(c, 0, 0, 24, 24);
      fp = Array.prototype.join.call(t.getImageData(0, 0, 24, 24).data, ",");
    } catch (e) { if (st.kind === "page") setCanvasKind(c, st, null); return; }
    if (fp === st.fp || ++st.tries > 30) { st.doneFp = fp; findPhotos(c, st); return; }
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
    } catch (e) { if (st.kind === "page") setCanvasKind(c, st, null); return; }
    if (st.kind === "page" && !setCanvasKind(c, st, paperShare(data))) { scratch.width = scratch.height = 0; return; }
    if (!settings.photos) { removeOverlay(st); scratch.width = scratch.height = 0; return; }
    const cssW = c.getBoundingClientRect().width || W;
    const T = Math.max(12, Math.round(24 * W / cssW));       // ~24 CSS px tiles
    const boxes = photoBoxes(data, W, H, T).map((b) => b.map((v) => Math.round(v / shrink)));
    scratch.width = scratch.height = 0;
    drawOverlay(c, st, boxes);
  }

  // Whole-site mode: is this canvas a page of a document (mostly paper, so it should be
  // recoloured like text) or a picture (keep its colours)? Returns true for a document.
  // share is null when the canvas can't be read (it holds pictures from another site).
  function setCanvasKind(c, st, share) {
    // Google Docs' page tiles are always document pages, whatever is drawn on them.
    const doc = c.matches(".kix-canvas-tile-content") ? true : share === null ? c.offsetWidth * c.offsetHeight > innerWidth * innerHeight * 0.3 : share > 0.45;
    c.classList.toggle("folio-media", !doc);
    if (!doc) removeOverlay(st);
    return doc;
  }

  function paperShare(d) {
    let n = 0, paper = 0;
    const step = Math.max(4, Math.floor(d.length / 4 / 20000)) * 4;
    for (let i = 0; i < d.length; i += step) { n++; if (kind(d, i) === 0) paper++; }
    return n ? paper / n : 0;
  }

  // Pixel kinds: paper (light and nearly grey), colour (clearly coloured), mid (greys), dark (ink).
  function kind(d, i) {
    if (d[i + 3] < 128) return 0;      // see-through: the paper behind shows (Google Docs draws text on a clear canvas)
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

})();
