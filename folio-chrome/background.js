// Folio Night's background worker: keeps the toolbar icon in step with each tab, remembers which
// tabs have a pdf.js viewer (so the popup can say so), and handles the Alt+Shift+N shortcut.
importScripts("palettes.js");
const F = self.FolioPalettes;

const ICON_ON = { 16: "icons/folio-16.png", 32: "icons/folio-32.png", 48: "icons/folio-48.png", 128: "icons/folio-128.png" };
const ICON_OFF = { 16: "icons/folio-off-16.png", 32: "icons/folio-off-32.png", 48: "icons/folio-off-48.png", 128: "icons/folio-off-128.png" };

chrome.runtime.onMessage.addListener((msg, sender) => {
  const tabId = sender.tab && sender.tab.id;
  if (tabId == null) return;
  // Remember which site the tab's viewer belongs to, so the popup can name it.
  if (msg.type === "folio-found") {
    chrome.storage.session.set({ ["found:" + tabId]: msg.host || true });
  } else if (msg.type === "folio-state") {
    chrome.storage.session.set({ ["found:" + tabId]: msg.host || true });
    chrome.action.setIcon({ tabId, path: msg.on ? ICON_ON : ICON_OFF }).catch(() => {});
    chrome.action.setTitle({ tabId, title: msg.on ? "Folio Night is on for this page" : "Folio Night is off for this page" }).catch(() => {});
  }
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === "loading") chrome.storage.session.remove("found:" + tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove("found:" + tabId));

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "toggle-site" || !tab || !tab.url) return;
  const host = F.hostOf(tab.url);
  if (!host) return;
  const s = F.withDefaults(await chrome.storage.sync.get(null));
  s.sites[host] = !F.isOn(s, host);
  if (s.sites[host] === s.everywhere) delete s.sites[host];
  await chrome.storage.sync.set({ sites: s.sites });
});
