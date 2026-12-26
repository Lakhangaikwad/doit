// Only the source tab ID is passed to the extension page. Site permission
// and consent are still checked separately when the user starts a task.
const openingWindows = new Map();
// A toolbar popup may close as soon as focus moves. Hand off its draft
// through the worker, without putting text in the URL or browser storage.
const floatingDrafts = new Map();

function takeFloatingDraft(tabId) {
  const draft = floatingDrafts.get(tabId);
  floatingDrafts.delete(tabId);
  return draft || null;
}

async function openFloatingWindow(tabId, draft) {
  if (!Number.isSafeInteger(tabId) || tabId < 0) throw new Error("Select a webpage tab first.");
  if (typeof draft?.text === "string" && (draft.text || draft.guide)) {
    floatingDrafts.set(tabId, draft);
    setTimeout(() => {
      if (floatingDrafts.get(tabId) === draft) floatingDrafts.delete(tabId);
    }, 10000);
  }
  if (openingWindows.has(tabId)) return openingWindows.get(tabId);
  const pending = focusOrCreateWindow(tabId);
  openingWindows.set(tabId, pending);
  try {
    return await pending;
  } catch (error) {
    floatingDrafts.delete(tabId);
    throw error;
  } finally {
    openingWindows.delete(tabId);
  }
}

async function focusOrCreateWindow(tabId) {
  const tab = await getWebTab(tabId);
  if (!tab.active) throw new Error("Switch back to the webpage tab and try again.");
  const url = chrome.runtime.getURL(`popup.html?tabId=${tabId}`);
  // Find our own extension documents after a service worker restart. The
  // pending URL also covers a second invocation while the page is loading.
  const [contexts, popups] = await Promise.all([
    chrome.runtime.getContexts?.({ documentUrls: [url] }),
    chrome.windows.getAll({ windowTypes: ["popup"], populate: true }),
  ]);
  const existing = popups.find(win => win.incognito === tab.incognito && (
    contexts?.some(context => context.windowId === win.id)
    || win.tabs?.some(item => (item.pendingUrl || item.url) === url)
  ));
  if (existing) {
    const update = { focused: true };
    if (existing.state === "minimized") update.state = "normal";
    await chrome.windows.update(existing.id, update);
    if (floatingDrafts.has(tabId)) {
      chrome.runtime.sendMessage({ type: "DOIT_DRAFT_READY", tabId }).catch(() => {});
    }
    return { ok: true, windowId: existing.id };
  }

  const source = await chrome.windows.get(tab.windowId);
  const options = { url, type: "popup", focused: true, incognito: tab.incognito, width: 500, height: 320 };
  if (Number.isFinite(source.width) && Number.isFinite(source.left)) {
    options.width = Math.min(options.width, Math.max(320, source.width));
    options.left = source.left + Math.max(0, Math.round((source.width - options.width) / 2));
  }
  if (Number.isFinite(source.top) && Number.isFinite(source.height)) {
    options.top = source.top + Math.max(0, Math.min(96, source.height - options.height));
  }
  const created = await chrome.windows.create(options);
  if (!created) throw new Error("Chrome could not open the command window.");
  return { ok: true, windowId: created.id };
}

async function launchFloatingWindow(tab) {
  if (!tab) [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return openFloatingWindow(tab?.id);
}

function reportLaunchError(error) {
  console.warn("Could not open the doit command window.", error.message);
}

chrome.action.onClicked.addListener(tab => {
  chrome.storage.local.get("doitDisplayMode").then(({ doitDisplayMode }) => {
    if (doitDisplayMode === "floating") return launchFloatingWindow(tab);
  }).catch(reportLaunchError);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "toggle-floating") launchFloatingWindow(tab).catch(reportLaunchError);
});
