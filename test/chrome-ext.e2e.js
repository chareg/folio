// Folio Night (folio-chrome/) in a real Chromium: a pdf.js viewer embedded in an iframe on a
// "portal" page gets Folio's night pages, its photo keeps its colours, moods switch, and the
// per-site switch turns it all off again.
//
// Run: NODE_PATH=/opt/node22/lib/node_modules xvfb-run -a node test/chrome-ext.e2e.js [--shots dir]
// Needs Playwright with Chromium, and the pdf.js generic viewer (downloaded once into test/out/).
// Uses only test/fixtures/colours.pdf (made by test/make-fixture-pdf.js) and pdf.js's own sample.
const { chromium } = require("playwright");
const assert = require("assert/strict");
const http = require("http");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFileSync } = require("child_process");

const repo = path.join(__dirname, "..");
const EXT = path.join(repo, "folio-chrome");
const PDFJS_V = "4.10.38";
const OUT = path.join(__dirname, "out");
const PDFJS = path.join(OUT, "pdfjs-" + PDFJS_V);
const shotsArg = process.argv.indexOf("--shots");
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null;
let passed = 0, failed = 0;

function ensurePdfjs() {
  if (fs.existsSync(path.join(PDFJS, "web", "viewer.html"))) return;
  fs.mkdirSync(PDFJS, { recursive: true });
  const zip = path.join(OUT, "pdfjs.zip");
  execFileSync("curl", ["-sSfL", "-o", zip, `https://github.com/mozilla/pdf.js/releases/download/v${PDFJS_V}/pdfjs-${PDFJS_V}-dist.zip`]);
  execFileSync("unzip", ["-q", "-o", zip, "-d", PDFJS]);
}

const PORTAL = `<!doctype html><html><head><title>Portal</title><style>
  body { font: 14px system-ui; margin: 0; background: #f3f4f6 } header { background: #0b5394; color: #fff; padding: 12px 20px; font-weight: 600 }
  main { padding: 16px } iframe { width: 100%; height: 820px; border: 1px solid #ccc; background: #fff }
</style></head><body><header>Sample portal (test page)</header><main>
<iframe src="/web/viewer.html?file=/colours.pdf#zoom=page-width"></iframe></main></body></html>`;

// A made-up website for whole-site mode: a fixed header, text, a photo, a small icon, a
// background-image banner and the pdf.js viewer in an iframe.
const PHOTO_JS = `function photo(w, h) { const p = document.createElement("canvas"); p.width = w; p.height = h; const c = p.getContext("2d");
  const g = c.createLinearGradient(0, 0, w, h); g.addColorStop(0, "#ff7a59"); g.addColorStop(.5, "#ffd166"); g.addColorStop(1, "#3a86ff");
  c.fillStyle = g; c.fillRect(0, 0, w, h); c.fillStyle = "#2b9348"; c.beginPath(); c.arc(w * .7, h * 1.05, h * .6, 0, 7); c.fill(); return p; }`;
const SITE = `<!doctype html><html><head><title>Site</title><style>
  body { font: 15px/1.5 system-ui; margin: 0; background: #ffffff; color: #1f2328 }
  header { position: fixed; top: 0; left: 0; right: 0; height: 48px; background: #0b5394; color: #fff; display: flex; align-items: center; padding: 0 20px; gap: 10px; z-index: 5 }
  main { padding: 72px 24px 24px; max-width: 900px } .card { border: 1px solid #d0d7de; border-radius: 8px; padding: 12px 16px; background: #f6f8fa }
  #banner { height: 120px; border-radius: 8px; background-size: cover } iframe { width: 100%; height: 600px; border: 1px solid #ccc }
  #icon { width: 20px; height: 20px }
</style></head><body><header><img id="icon"><b>Sample site (test page)</b></header><main>
<h1>Whole-site mode</h1><p>Plain text on a white page should turn into Folio's soft ink on a dark page. <a href="#">A link.</a></p>
<div class="card">A light grey card with a border.</div>
<p><img id="photo" width="360" height="180"></p><div id="banner"></div>
<p>The viewer below is pdf.js in an iframe:</p><iframe src="/web/viewer.html?file=/colours.pdf#zoom=page-width"></iframe>
<div style="height: 1200px"></div></main>
<script>${PHOTO_JS}
  document.getElementById("photo").src = photo(360, 180).toDataURL();
  document.getElementById("banner").style.backgroundImage = "url(" + photo(800, 120).toDataURL() + ")";
  const i = document.createElement("canvas"); i.width = i.height = 20; const x = i.getContext("2d"); x.fillStyle = "#1f2328"; x.fillRect(4, 4, 12, 12);
  document.getElementById("icon").src = i.toDataURL();
</script></body></html>`;
// A stand-in for an editor that draws its document on canvas, using Google Docs' class names
// (kix-*). The page is a canvas tile with text and a photo, with the caret and selection as DOM.
const DOCS = `<!doctype html><html><head><title>Doc</title><style>
  html, body { height: 100%; overflow: hidden } body { margin: 0; font: 14px Arial; background: #f9fbfd }
  .docs-toolbar { height: 40px; background: #edf2fa; display: flex; align-items: center; padding: 0 12px; gap: 8px; border-bottom: 1px solid #c7c7c7 }
  .docs-toolbar button { border: 0; background: transparent; padding: 4px 8px; border-radius: 4px; color: #444746 } .docs-toolbar button:hover { background: #dde3ea }
  .kix-appview-editor { position: absolute; top: 41px; bottom: 0; left: 0; right: 0; overflow: auto; background: #f9fbfd }
  .kix-page-paginated { position: relative; width: 816px; height: 1056px; margin: 20px auto; background: #fff; box-shadow: 0 1px 3px rgb(60 64 67 / .3) }
  .kix-canvas-tile-content { position: absolute; left: 0; top: 0; width: 816px; height: 1056px }
  .kix-cursor-caret { position: absolute; left: 300px; top: 118px; height: 20px; border-left: 2px solid #000 }
  .kix-canvas-tile-selection { position: absolute; left: 96px; top: 150px; width: 260px; height: 22px; background: rgb(51 103 214 / .3) }
</style></head><body>
<div class="docs-toolbar"><button>File</button><button>Edit</button><button>View</button><button>Insert</button><button>Format</button></div>
<div class="kix-appview-editor"><div class="kix-page-paginated"><canvas class="kix-canvas-tile-content" width="816" height="1056"></canvas>
<div class="kix-cursor-caret"></div><div class="kix-canvas-tile-selection"></div></div></div>
<script>${PHOTO_JS}
  const c = document.querySelector("canvas").getContext("2d");
  c.fillStyle = "#202124";   // like Docs: text on a see-through canvas over the white page
  c.font = "bold 26px Arial"; c.fillText("Canvas document", 96, 110);
  c.font = "15px Arial";
  for (let k = 0; k < 6; k++) c.fillText("Body text drawn on a canvas, like Google Docs does. Line " + (k + 1) + ".", 96, 166 + k * 24);
  c.fillStyle = "#c5221f"; c.fillText("Red text stays red.", 96, 166 + 6 * 24);
  c.drawImage(photo(400, 200), 96, 340);
</script></body></html>`;
// A portal that shows its pages inside an iframe (common in older web apps), with the pdf.js
// viewer in a further iframe inside that.
const SHELL = `<!doctype html><html><head><title>Shell</title><style>body { margin: 0; background: #fff; font: 14px system-ui }
  nav { height: 40px; background: #f3f4f6; border-bottom: 1px solid #ddd } iframe { display: block; width: 100%; height: 860px; border: 0 }</style></head>
<body><nav></nav><iframe src="/site.html"></iframe></body></html>`;
const WRITTEN = `<!doctype html><html><head><style>body { margin: 0; background: #fff } iframe { width: 100%; height: 800px; border: 0 }</style></head>
<body><iframe id="f"></iframe><script>const d = document.getElementById("f").contentDocument; d.open();
d.write('<!doctype html><html><head><style>body { margin: 0; background: #fff; color: #222; font: 15px system-ui; padding: 20px }</style></head><body><h1>Written in</h1><p>Text.</p></body></html>'); d.close();</script></body></html>`;
const DARK = `<!doctype html><html><head><title>Dark</title><style>body { margin: 0; background: #0d1117; color: #e6edf3; font: 15px system-ui; padding: 40px }</style></head>
<body><h1>Already dark</h1><p>This site has its own dark look.</p></body></html>`;

function serve() {
  const types = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css",
    ".pdf": "application/pdf", ".svg": "image/svg+xml", ".png": "image/png", ".gif": "image/gif", ".ftl": "text/plain",
    ".bcmap": "application/octet-stream", ".pfb": "application/octet-stream", ".ttf": "font/ttf" };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    const pages = { "/": PORTAL, "/portal.html": PORTAL, "/site.html": SITE, "/docs.html": DOCS, "/dark.html": DARK, "/shell.html": SHELL, "/written.html": WRITTEN };
    if (pages[url]) { res.writeHead(200, { "content-type": "text/html" }); return res.end(pages[url]); }
    const file = url === "/colours.pdf" ? path.join(__dirname, "fixtures", "colours.pdf") : path.join(PDFJS, path.normalize(url));
    if (!file.startsWith(PDFJS) && !file.endsWith("colours.pdf")) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
      res.end(buf);
    });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

(async () => {
  ensurePdfjs();
  if (!fs.existsSync(path.join(__dirname, "fixtures", "colours.pdf"))) execFileSync("node", [path.join(__dirname, "make-fixture-pdf.js")]);
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "folio-chrome-"));
  const ctx = await chromium.launchPersistentContext(profile, {
    headless: false, viewport: { width: 1100, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`]
  });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker");
  const extId = sw.url().split("/")[2];
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const step = async (name, fn) => {
    try { await fn(); passed++; console.log("  ok  " + name); }
    catch (e) { failed++; console.log("  FAIL " + name + "\n       " + (e && e.message)); }
  };
  const viewer = () => page.frames().find((f) => f.url().includes("viewer.html"));
  const settings = (patch) => sw.evaluate((p) => chrome.storage.sync.set(p), patch);
  // Colour of one screen pixel (CSS px in the iframe's page 1), as the user sees it.
  const pixelAt = async (fx, fy) => {
    const r = await viewer().evaluate(([fx, fy]) => {
      const c = document.querySelector('.page[data-page-number="1"] canvas'); const b = c.getBoundingClientRect();
      return { x: b.left + b.width * fx, y: b.top + b.height * fy };
    }, [fx, fy]);
    const box = await (await page.$("iframe")).boundingBox();
    const png = await page.screenshot({ clip: { x: box.x + r.x, y: box.y + r.y, width: 1, height: 1 }, scale: "css" });
    return page.evaluate(async (b64) => {
      const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
      const c = document.createElement("canvas"); c.width = c.height = 1; const x = c.getContext("2d"); x.drawImage(img, 0, 0);
      return Array.from(x.getImageData(0, 0, 1, 1).data.slice(0, 3));
    }, png.toString("base64"));
  };
  const near = (got, hex, tol = 14) => {
    const want = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= tol), `got rgb(${got}) want ${hex}`);
  };
  // page 1 of colours.pdf (A4, 595x842pt): a paper margin, and the middle of the photo
  const PAPER = [0.04, 0.5], PHOTO = [0.25, 0.42];

  await page.goto(base + "/portal.html");
  await viewer().waitForSelector('.page[data-page-number="1"] canvas.folio-page', { timeout: 15000 });
  await viewer().waitForSelector("canvas.folio-photo", { timeout: 15000 });
  await page.waitForTimeout(400);

  await step("finds pdf.js inside the iframe and switches Night on", async () => {
    const s = await viewer().evaluate(() => ({
      mood: document.documentElement.getAttribute("data-folio-night"),
      viewerDoc: document.documentElement.hasAttribute("data-folio-viewer-doc"),
      filter: getComputedStyle(document.querySelector("canvas.folio-page")).filter,
      desk: getComputedStyle(document.getElementById("viewerContainer")).backgroundColor,
      toolbar: getComputedStyle(document.documentElement).getPropertyValue("--toolbar-bg-color").trim()
    }));
    assert.equal(s.mood, "night");
    assert.ok(s.viewerDoc);
    assert.match(s.filter, /#folio-night-filter/);
    assert.equal(s.desk, "rgb(16, 14, 21)");
    assert.equal(s.toolbar, "#1d1a25");
    const portal = await page.evaluate(() => document.documentElement.hasAttribute("data-folio-night"));
    assert.equal(portal, false, "the portal page around the viewer is left alone");
  });
  await step("paper becomes Folio's night page", async () => near(await pixelAt(...PAPER), "#201c29"));
  await step("the photo keeps its colours (dimmed a touch)", async () => {
    const [r, g, b] = await pixelAt(...PHOTO);
    assert.ok(r > 150 && r > b + 60, `photo pixel rgb(${r},${g},${b}) should stay warm`);
  });
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, "night.png") });
  }
  await step("Mist mood repaints the page sage", async () => {
    await settings({ palette: "mist" });
    await page.waitForTimeout(500);
    near(await pixelAt(...PAPER), "#f6f8f5");
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "mist.png") });
    await settings({ palette: "night" });
  });
  await step("turning the site off restores the original page", async () => {
    await settings({ sites: { "127.0.0.1": false } });
    await page.waitForTimeout(500);
    const s = await viewer().evaluate(() => ({
      attr: document.documentElement.hasAttribute("data-folio-night"),
      overlays: document.querySelectorAll("canvas.folio-photo").length
    }));
    assert.equal(s.attr, false);
    assert.equal(s.overlays, 0);
    near(await pixelAt(...PAPER), "#ffffff", 3);
    await settings({ sites: {} });
    await page.waitForTimeout(500);
    near(await pixelAt(...PAPER), "#201c29");
  });
  await step("zooming re-renders and the photo is found again", async () => {
    await viewer().evaluate(() => window.PDFViewerApplication.pdfViewer.currentScaleValue = "1.5");
    await page.waitForTimeout(2500);
    const n = await viewer().evaluate(() => document.querySelectorAll('.page[data-page-number="1"] canvas.folio-photo:not([hidden])').length);
    assert.equal(n, 1);
    await viewer().evaluate(() => window.PDFViewerApplication.pdfViewer.currentScaleValue = "page-width");
    await page.waitForTimeout(1500);
  });
  await step("pdf.js's own sample paper (text and figures) has no photo boxes on text", async () => {
    await viewer().evaluate(() => window.PDFViewerApplication.open({ url: "compressed.tracemonkey-pldi-09.pdf" }));
    await page.waitForTimeout(3500);
    const s = await viewer().evaluate(() => ({
      pages: document.querySelectorAll("canvas.folio-page").length,
      photo: document.querySelectorAll('.page[data-page-number="1"] canvas.folio-photo').length
    }));
    assert.ok(s.pages >= 1);
    assert.equal(s.photo, 0, "page 1 is all text");
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "tracemonkey.png") });
  });
  await step("popup shows this site and its switch", async () => {
    // the tab the content script reported a pdf.js viewer in
    const tabId = await sw.evaluate(async () => Number(Object.keys(await chrome.storage.session.get(null))[0].split(":")[1]));
    const pop = await ctx.newPage();
    await pop.setViewportSize({ width: 316, height: 470 });
    // The popup asks for the active tab; point it at the portal tab instead of itself.
    await pop.addInitScript((id) => {
      chrome.tabs.query = async () => [await chrome.tabs.get(id)];
    }, tabId);
    await pop.goto(`chrome-extension://${extId}/popup.html`);
    await pop.waitForTimeout(400);
    assert.equal(await pop.textContent("#host"), "127.0.0.1");
    assert.equal(await pop.isChecked("#site-on"), true);
    assert.match(await pop.textContent("#status"), /Theming the PDF viewer in Night/);
    if (SHOTS) await pop.screenshot({ path: path.join(SHOTS, "popup.png") });
    await pop.close();
  });
  // ---- whole-site mode
  // Colour of a screen pixel at CSS point (x, y) of the page, as the user sees it.
  const screenAt = async (x, y) => {
    const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 }, scale: "css" });
    return page.evaluate(async (b64) => {
      const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
      const c = document.createElement("canvas"); c.width = c.height = 1; const x = c.getContext("2d"); x.drawImage(img, 0, 0);
      return Array.from(x.getImageData(0, 0, 1, 1).data.slice(0, 3));
    }, png.toString("base64"));
  };
  const centre = (sel, fx = 0.5, fy = 0.5, frame = page) => frame.evaluate(([sel, fx, fy]) => {
    const b = document.querySelector(sel).getBoundingClientRect(); return [b.left + b.width * fx, b.top + b.height * fy];
  }, [sel, fx, fy]);
  const F_NIGHT_NAV = "#282433";   // #f3f4f6 through the Night filter (checked loosely)
  const warm = ([r, g, b]) => assert.ok(r > 150 && r > b + 60, `rgb(${r},${g},${b}) should stay warm`);

  await step("whole-site mode is off until switched on for the site", async () => {
    await page.goto(base + "/site.html");
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute("data-folio-page")), false);
    near(await screenAt(600, 300), "#ffffff", 3);
  });
  await step("whole site: page turns Folio night, header stays in place", async () => {
    await settings({ whole: { "127.0.0.1": true } });
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-folio-page")), "night");
    near(await screenAt(600, 300), "#201c29");
    await page.evaluate(() => scrollTo(0, 400));
    await page.waitForTimeout(200);
    const top = await page.evaluate(() => document.querySelector("header").getBoundingClientRect().top);
    assert.equal(top, 0, "fixed header still fixed");
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(200);
  });
  await step("whole site: photo and background banner keep colours, the small icon flips", async () => {
    warm(await screenAt(...await centre("#photo", 0.2, 0.3)));
    warm(await screenAt(...await centre("#banner", 0.1, 0.3)));
    const cls = await page.evaluate(() => ({ icon: document.getElementById("icon").classList.contains("folio-media"),
      photo: document.getElementById("photo").classList.contains("folio-media") }));
    assert.deepEqual(cls, { icon: false, photo: true });
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "site.png") });
  });
  await step("whole site: the pdf.js iframe keeps its own PDF treatment (no double recolour)", async () => {
    await page.evaluate(() => document.querySelector("iframe").scrollIntoView());
    await page.waitForTimeout(2500);
    const f = viewer();
    await f.waitForSelector("canvas.folio-photo", { timeout: 15000 });
    const s = await f.evaluate(() => ({ pdf: document.documentElement.getAttribute("data-folio-night"), target: document.documentElement.getAttribute("data-folio-target") }));
    assert.deepEqual(s, { pdf: "night", target: "lifted" });   // it lifts the page's filter off itself
    const box = await (await page.$("iframe")).boundingBox();
    const [x, y] = await centre('.page[data-page-number="1"] canvas', 0.04, 0.5, f);
    near(await screenAt(box.x + x, box.y + y), "#201c29");
    const [px, py] = await centre('.page[data-page-number="1"] canvas', 0.25, 0.42, f);
    warm(await screenAt(box.x + px, box.y + py));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "site-pdf.png") });
  });
  await step("site inside an iframe: recoloured once, not twice (no washed-out lavender)", async () => {
    await page.goto(base + "/shell.html");
    await page.waitForTimeout(2500);
    const site = page.frames().find((f) => f.url().endsWith("/site.html"));
    const roles = { shell: await page.evaluate(() => document.documentElement.getAttribute("data-folio-target")),
      site: await site.evaluate(() => document.documentElement.getAttribute("data-folio-target")) };
    assert.deepEqual(roles, { shell: "html", site: "covered" });
    near(await screenAt(600, 140), "#201c29");            // the framed page's white paper
    near(await screenAt(600, 20), F_NIGHT_NAV, 18);         // the shell's light grey nav, recoloured once
    const iframeTop = (await (await page.$("iframe")).boundingBox()).y;
    await site.evaluate(() => document.querySelector("iframe").scrollIntoView());
    await page.waitForTimeout(2500);
    const v = page.frames().find((f) => f.url().includes("viewer.html"));
    assert.equal(await v.evaluate(() => document.documentElement.getAttribute("data-folio-target")), "lifted");
    const vb = await (await site.$("iframe")).boundingBox();
    const [x, y] = await centre('.page[data-page-number="1"] canvas', 0.04, 0.5, v);
    near(await screenAt(vb.x + x, vb.y + y), "#201c29");
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "shell.png") });
  });
  await step("a frame the page writes into itself is recoloured once (was washed-out lavender)", async () => {
    await page.goto(base + "/written.html");
    await page.waitForTimeout(2000);
    near(await screenAt(500, 400), "#201c29");
  });
  await step("canvas document (Google Docs style, see-through canvas): page dark, text light, photo kept, caret visible", async () => {
    await page.goto(base + "/docs.html");
    await page.waitForSelector("canvas.folio-photo", { timeout: 10000 });
    await page.waitForTimeout(300);
    const cls = await page.evaluate(() => document.querySelector(".kix-canvas-tile-content").classList.contains("folio-media"));
    assert.equal(cls, false, "the document canvas is recoloured, not kept");
    near(await screenAt(...await centre(".kix-canvas-tile-content", 0.06, 0.75)), "#201c29");
    warm(await screenAt(...await centre(".kix-canvas-tile-content", 0.2, 0.4)));
    // the heading's ink (black on the canvas) must come out light
    const ink = await page.evaluate(() => {
      const c = document.querySelector("canvas"), d = c.getContext("2d").getImageData(96, 84, 230, 34).data;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 250 && d[i] < 60) { const p = i / 4; return [96 + p % 230, 84 + Math.floor(p / 230)]; }
    });
    const box = await page.evaluate(() => { const b = document.querySelector("canvas").getBoundingClientRect(); return [b.left, b.top]; });
    const inkPx = await screenAt(box[0] + ink[0] + 0.5, box[1] + ink[1] + 0.5);
    assert.ok(inkPx.every((v) => v > 150), `black text shows as rgb(${inkPx}), should be light`);
    const caret = await screenAt(...await centre(".kix-cursor-caret"));
    assert.ok(caret.every((v) => v > 180), `caret rgb(${caret}) should be light`);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "docs.png") });
  });
  await step("canvas document: typing a new picture in is picked up", async () => {
    await page.evaluate(() => { const c = document.querySelector("canvas").getContext("2d"); c.drawImage(photo(300, 150), 96, 620); });
    await page.waitForTimeout(3500);
    warm(await screenAt(...await centre(".kix-canvas-tile-content", 0.2, 0.65)));
  });
  await step("canvas document: the mouse wheel still scrolls the editor", async () => {
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-folio-target")), "split");
    await page.mouse.move(600, 500);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(600);
    const top = await page.evaluate(() => document.querySelector(".kix-appview-editor").scrollTop);
    assert.ok(top > 100, `editor scrollTop ${top}`);
  });
  await step("a site that is already dark is left alone", async () => {
    await settings({ whole: { "127.0.0.1": true } });
    await page.goto(base + "/dark.html");
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute("data-folio-page")), false);
    near(await screenAt(500, 400), "#0d1117", 3);
    await settings({ whole: {} });
  });
  await step("no page errors", async () => assert.deepEqual(errors, []));

  await ctx.close();
  server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
