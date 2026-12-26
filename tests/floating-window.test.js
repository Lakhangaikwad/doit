const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const url = "chrome-extension://doit/popup.html?tabId=7";
const message = { type: "DOIT_OPEN_FLOATING", tabId: 7 };
const flush = () => new Promise(resolve => setImmediate(resolve));

function worker(mode) {
  const tab = { id: 7, windowId: 1, active: true, incognito: false, url: "https://example.org/secret" };
  const settings = { doitDisplayMode: mode };
  const created = [], updated = [], popups = [], contexts = [];
  const handlers = {}, display = {};
  const event = name => ({ addListener(fn) { handlers[name] = fn; } });
  const context = vm.createContext({
    URL, console, setTimeout: (fn, delay) => setTimeout(fn, delay).unref(),
    chrome: {
      runtime: {
        onInstalled: event("install"), onStartup: event("startup"), onMessage: event("message"),
        getURL: path => "chrome-extension://doit/" + path,
        getContexts: async ({ documentUrls }) => contexts.filter(item => documentUrls.includes(item.documentUrl)),
      },
      action: { onClicked: event("click"), setPopup: async ({ popup }) => { display.popup = popup; } },
      sidePanel: { setPanelBehavior: async ({ openPanelOnActionClick }) => { display.panel = openPanelOnActionClick; } },
      commands: { onCommand: event("command") },
      storage: { local: { get: async () => settings }, onChanged: event("storage") },
      tabs: { get: async id => id === tab.id ? tab : undefined, query: async () => [tab] },
      windows: {
        getAll: async () => popups,
        get: async () => ({ left: -1200, width: 1000, top: 20, height: 800 }),
        create: async options => { created.push(structuredClone(options)); return { id: 42 }; },
        update: async (id, options) => updated.push({ id, ...options }),
      },
    },
    importScripts: (...files) => files.forEach(file => {
      vm.runInContext(readFileSync(join(__dirname, "..", file), "utf8"), context, { filename: file });
    }),
  });
  context.importScripts("background.js");
  return { context, tab, handlers, display, settings, created, updated, popups, contexts };
}

test("toolbar preserves popup and side panel modes, and opens a floating window only in floating mode", async () => {
  const { context, handlers, settings, tab, created, display } = worker();
  for (const [mode, popup, panel] of [[undefined, "popup.html", false], ["sidepanel", "", true], ["floating", "", false]]) {
    settings.doitDisplayMode = mode;
    await context.applyDisplayMode();
    assert.deepEqual(display, { popup, panel });
    handlers.click(tab);
    await flush();
    assert.equal(created.length, mode === "floating" ? 1 : 0);
  }
  assert.deepEqual(created[0], { type: "popup", focused: true, incognito: false, url, width: 500, height: 320, left: -950, top: 116 });
});

test("simultaneous shortcut and button requests share a single window", async () => {
  const { tab, handlers, created, context } = worker("popup");
  handlers.command("toggle-floating", tab);
  const response = await context.handleMessage(message);
  assert.equal(response.windowId, 42);
  assert.equal(created.length, 1);
});

test("shortcut restores only the matching minimized window after source navigation", async () => {
  const { handlers, popups, contexts, tab, created, updated } = worker("sidepanel");
  tab.url = "https://example.org/next";
  popups.push({ id: 5, incognito: false, tabs: [{ url: url + "0" }] }, { id: 6, incognito: false, state: "minimized" });
  contexts.push({ windowId: 6, documentUrl: url });
  handlers.command("toggle-floating");
  await flush();
  assert.deepEqual(updated, [{ id: 6, focused: true, state: "normal" }]);
  assert.equal(created.length, 0);
});

test("commands never bind to inactive, missing or internal tabs or accept a webpage sender", async () => {
  const { tab, context, handlers, created } = worker("floating");
  assert.equal(handlers.message(message, { url: tab.url }), false);
  await assert.rejects(context.handleMessage({ ...message, tabId: "7" }), /webpage/);
  await assert.rejects(context.handleMessage({ ...message, tabId: 9 }), /accessible/);
  tab.active = false;
  await assert.rejects(context.handleMessage(message), /Switch back/);
  tab.active = true;
  tab.url = "chrome://extensions/";
  await assert.rejects(context.handleMessage(message), /HTTP/);
  assert.equal(created.length, 0);
});

test("a draft is available once to the matching floating document without exposing it in the URL", async () => {
  const { context, handlers, created } = worker("popup");
  const draft = { text: "my private draft", guide: true };
  await context.handleMessage({ ...message, draft });
  assert.equal(created[0].url, url);
  const received = [];
  const take = sender => handlers.message({ type: "DOIT_TAKE_DRAFT", tabId: 7 }, { url: sender }, value => received.push(value));
  take("https://example.org");
  take(url + "0");
  take(url);
  take(url);
  assert.deepEqual(received, [draft, null]);
});
