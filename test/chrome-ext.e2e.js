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

function serve() {
  const types = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css",
    ".pdf": "application/pdf", ".svg": "image/svg+xml", ".png": "image/png", ".gif": "image/gif", ".ftl": "text/plain",
    ".bcmap": "application/octet-stream", ".pfb": "application/octet-stream", ".ttf": "font/ttf" };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    if (url === "/" || url === "/portal.html") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PORTAL); }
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
  await step("no page errors", async () => assert.deepEqual(errors, []));

  await ctx.close();
  server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
