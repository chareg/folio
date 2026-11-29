// Folio's moods for PDF pages, shared by the content script, the popup and the background worker.
//
// The colours are the same ones Folio's reader uses for its PDF pages (see app/index.html,
// --page / --ink / --desk). Night and Mist are Folio's own moods; Midnight is a deeper Night
// for very dark rooms.
(function (root) {
  "use strict";

  const PALETTES = {
    night: {
      name: "Night", dark: true,
      page: "#201c29", ink: "#e3dde9", desk: "#100e15",
      bg: "#15131b", raise: "#1d1a25", fg: "#e8e3ee", muted: "#8e879a", rule: "#2e2a38",
      accent: "#f08bbe", select: "#5a2b45"
    },
    midnight: {
      name: "Midnight", dark: true,
      page: "#141218", ink: "#d8d2df", desk: "#0a090d",
      bg: "#0e0d12", raise: "#17151c", fg: "#e3dde9", muted: "#857e90", rule: "#24212c",
      accent: "#f08bbe", select: "#4a2339"
    },
    mist: {
      name: "Mist", dark: false,
      page: "#f6f8f5", ink: "#1c2620", desk: "#e1e7e0",
      bg: "#edf1ec", raise: "#f6f8f5", fg: "#1c2620", muted: "#6c7a71", rule: "#d5ddd5",
      accent: "#2b6a55", select: "#c7dfd1"
    }
  };

  // sites: per-site on/off overrides. whole: sites where the whole page is themed, not just PDFs.
  const DEFAULTS = { everywhere: true, palette: "night", photos: true, sites: {}, whole: {} };

  function withDefaults(s) {
    const out = Object.assign({}, DEFAULTS, s || {});
    out.sites = Object.assign({}, (s && s.sites) || {});
    out.whole = Object.assign({}, (s && s.whole) || {});
    if (!PALETTES[out.palette]) out.palette = DEFAULTS.palette;
    return out;
  }

  function isOn(settings, host) {
    return Object.prototype.hasOwnProperty.call(settings.sites, host) ? !!settings.sites[host] : !!settings.everywhere;
  }

  // The site a page belongs to. Inside an iframe this is the top page's site, so one switch
  // in the popup covers a viewer however deeply it is embedded.
  function hostOf(url) {
    try {
      const u = new URL(url);
      if (u.protocol === "file:") return "local files";
      return u.hostname || u.protocol.replace(":", "");
    } catch (e) {
      return "";
    }
  }

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex).trim());
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [255, 255, 255];
  }

  // Folio's page recolouring (app/pdf/recolor.js), written as an SVG filter so the GPU can
  // apply it to pdf.js canvases while they scroll and re-render:
  //   1. A lookup table per channel drops off-white "paper" noise and, on dark pages,
  //      bends the ink curve a little so thin grey text stays readable without glare.
  //   2. A colour matrix maps how much ink a pixel has (1 - luminance) onto a line from the
  //      mood's paper colour to its ink colour, then adds the pixel's own colour back on top.
  // So black text becomes Folio's ink, white paper becomes Folio's page, and red text stays red.
  function filterSpec(p) {
    const paper = hexToRgb(p.page).map((v) => v / 255);
    const ink = hexToRgb(p.ink).map((v) => v / 255);
    const N = 32, table = [];
    for (let i = 0; i <= N; i++) {
      const v = i / N;
      const t = Math.max(0, ((1 - v) * 255 - 14) / 241);
      const k = p.dark ? Math.pow(t, 0.9) : t;
      table.push((1 - k).toFixed(4));
    }
    const w = [54 / 256, 183 / 256, 19 / 256];
    const chroma = p.dark ? 0.92 : 1;
    const rows = [];
    for (let c = 0; c < 3; c++) {
      const d = ink[c] - paper[c] + chroma;
      const row = w.map((wi, j) => (-d * wi + (j === c ? chroma : 0)).toFixed(5));
      rows.push(row.join(" ") + " 0 " + ink[c].toFixed(5));
    }
    rows.push("0 0 0 1 0");
    return { table: table.join(" "), matrix: rows.join("  "), photoDim: p.dark ? 0.86 : 1 };
  }

  // The filter that undoes a colour matrix (and dims by `dim`), for photos, videos and iframes
  // inside a page that whole-site mode recolours: page(undo(x)) = dim * x, as far as 0..1 allows.
  function inverseMatrix(values, dim) {
    const v = String(values).trim().split(/\s+/).map(Number);
    const A = [0, 1, 2].map((r) => v.slice(r * 5, r * 5 + 3));
    const b = [v[4], v[9], v[14]];
    const [a, bb, c] = A[0], [d, e, f] = A[1], [g, h, i] = A[2];
    const det = a * (e * i - f * h) - bb * (d * i - f * g) + c * (d * h - e * g);
    const inv = [
      [(e * i - f * h) / det, (c * h - bb * i) / det, (bb * f - c * e) / det],
      [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
      [(d * h - e * g) / det, (bb * g - a * h) / det, (a * e - bb * d) / det]
    ];
    const rows = inv.map((row) => {
      const off = -(row[0] * b[0] + row[1] * b[1] + row[2] * b[2]);
      return row.map((x) => (x * dim).toFixed(5)).join(" ") + " 0 " + off.toFixed(5);
    });
    rows.push("0 0 0 1 0");
    return rows.join("  ");
  }

  root.FolioPalettes = { PALETTES, DEFAULTS, withDefaults, isOn, hostOf, hexToRgb, filterSpec, inverseMatrix };
})(typeof self !== "undefined" ? self : this);
