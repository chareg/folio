# Folio Night for PDFs (Chrome extension)

Reads PDFs in any **pdf.js** viewer in Folio's moods: dark pages, soft light ink, and photos that keep their colours. It works when the viewer is embedded in a page or inside an iframe.

![Folio Night on a pdf.js viewer in an iframe, with the popup](preview.png)

## Install (unpacked)

1. Unzip `Folio-Night-Chrome.zip` somewhere permanent, for example `Documents\Folio Night`.
2. Open `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped folder (the one with `manifest.json` in it).
4. Pin the Folio icon from the puzzle-piece menu. Open your PDF viewer and it turns dark by itself.

To update, replace the folder's files and click the reload arrow on the extension's card.

## Using it

- **This site** switch: turns Folio on or off for the site in the current tab. One switch covers every viewer on that site, including viewers in iframes.
- **Theme the whole site**: turns the site's own pages into Folio's colours too, not just the PDFs. Turn it on for each site you want. Photos, videos and big pictures keep their colours, and bars or buttons that are already dark keep theirs. Pages that already have a dark look are left alone. pdf.js viewers inside the site keep their PDF treatment, so nothing gets recoloured twice.
- **Google Docs** (and other editors that draw the document on a canvas): with "Theme the whole site" on for docs.google.com, the page turns dark, the text turns light, and pictures in the document keep their colours. This is re-checked every couple of seconds while you type.
- **Mood**: Night (Folio's plum night), Midnight (deeper, for very dark rooms), or Mist (Folio's soft sage paper).
- **Keep photos in colour**: pictures and logos keep their original colours (a little dimmed at night) instead of being flipped.
- **On for every site**: when it's off, Folio only runs on the sites you switch on.
- **Alt+Shift+N** switches the current site. You can change the key at `chrome://extensions/shortcuts`.

## How it works

- `content.js` runs in every frame and stays idle until it sees pdf.js markup (`.pdfViewer`, `#viewerContainer`, `.textLayer`, `.canvasWrapper`).
- Page canvases get an SVG colour filter built from Folio's recolouring (`app/pdf/recolor.js`). It maps paper to Folio's page colour and ink to Folio's ink, and keeps each pixel's own hue, so red text stays red. The GPU applies it, so scrolling and zooming stay smooth.
- After pdf.js finishes painting a page, the script looks at the page in tiles to find photos. It copies their original pixels onto a small canvas laid over the page.
- pdf.js's toolbar, sidebar and menus are themed through pdf.js's own CSS variables.

The extension only reads pixels to find photos. It never reads page text, never sends anything anywhere, and only stores your settings in Chrome sync storage. Chrome's built-in PDF viewer isn't pdf.js and can't be changed by extensions.

### Whole-site mode

The whole page gets Folio's paper/ink mapping as one filter. Photos, videos, iframes and big background pictures get the exact opposite filter, so they come out in their own colours, a little dimmed at night. Small images (under 64 px) are treated as icons and flip along with the text. A large canvas is checked to see if it's mostly paper: if it is, it's a document, so it's recoloured and its pictures are laid back on top in colour. If it isn't, it's a picture, so it keeps its colours.

To update an unpacked copy, unzip the new version over the old folder, then click the reload arrow on Folio's card in `chrome://extensions` and refresh your open tabs.

## Test

```
NODE_PATH=/opt/node22/lib/node_modules xvfb-run -a node test/chrome-ext.e2e.js [--shots dir]
```

The test downloads pdf.js's generic viewer into `test/out/` and embeds it in an iframe on a test page. It uses only `test/fixtures/colours.pdf` and pdf.js's public sample paper.
