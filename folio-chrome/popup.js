// Folio Night popup: this site's switch, the mood, and two preferences.
(async () => {
  const F = self.FolioPalettes;
  const $ = (id) => document.getElementById(id);

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const seen = tab ? (await chrome.storage.session.get("found:" + tab.id))["found:" + tab.id] : null;
  const found = !!seen;
  const host = tab && tab.url ? F.hostOf(tab.url) : (typeof seen === "string" ? seen : "");
  let s = F.withDefaults(await chrome.storage.sync.get(null));

  const save = (patch) => chrome.storage.sync.set(patch);

  // Moods
  const moods = $("moods");
  for (const [key, p] of Object.entries(F.PALETTES)) {
    const b = document.createElement("button");
    b.className = "mood";
    b.dataset.mood = key;
    b.innerHTML = `<i style="background:${p.page};color:${p.ink};--dot:${p.accent}">a</i>${p.name}`;
    b.addEventListener("click", () => { s.palette = key; save({ palette: key }); render(); });
    moods.appendChild(b);
  }

  // This site
  $("host").textContent = host || "this page";
  const siteOn = $("site-on");
  if (!host || /^(chrome|chrome-extension|edge|about)$/.test(host)) {
    siteOn.disabled = true;
    $("status").textContent = "Chrome doesn't let extensions change this page.";
  }
  siteOn.addEventListener("change", () => {
    if (siteOn.checked === s.everywhere) delete s.sites[host];
    else s.sites[host] = siteOn.checked;
    save({ sites: s.sites });
    render();
  });

  $("photos").addEventListener("change", (e) => { s.photos = e.target.checked; save({ photos: s.photos }); });
  $("everywhere").addEventListener("change", (e) => {
    s.everywhere = e.target.checked;
    // Keep this site where it is; only the default for other sites changes.
    if (host && s.sites[host] === s.everywhere) delete s.sites[host];
    save({ everywhere: s.everywhere, sites: s.sites });
    render();
  });

  function render() {
    const on = host ? F.isOn(s, host) : false;
    if (!siteOn.disabled) {
      siteOn.checked = on;
      const st = $("status");
      st.classList.toggle("found", found && on);
      st.textContent = !found
        ? (on ? "On here. No PDF viewer on this page yet." : "Off for this site.")
        : (on ? `Theming the PDF viewer in ${F.PALETTES[s.palette].name}.` : "PDF viewer found. Folio is off here.");
    }
    for (const b of moods.children) b.setAttribute("aria-pressed", String(b.dataset.mood === s.palette));
    $("photos").checked = s.photos;
    $("everywhere").checked = s.everywhere;
  }
  render();
})();
