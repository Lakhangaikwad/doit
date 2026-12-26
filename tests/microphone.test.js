const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const setupUrl = "chrome-extension://doit/microphone.html";

async function load(file, { permission = "prompt", failWindow = false, platform = "macOS" } = {}) {
  const elements = {};
  const windows = [];
  const tabs = [];
  const recognizers = [];
  const getElementById = id => elements[id] ??= {
    hidden: ["done", "help", "openTab"].includes(id), value: "",
    addEventListener(type, fn) { this[type] = fn; },
    append() {}, replaceChildren() {}, setAttribute() {}, focus() {},
    classList: { toggle() {}, contains: () => false }, style: { setProperty() {} },
  };
  const timers = [];
  const context = vm.createContext({
    setTimeout: (run, delay) => timers.push({ run, delay }),
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].run = () => {}; },
    document: { getElementById, createElement: getElementById, documentElement: getElementById("root") },
    navigator: {
      userAgentData: { platform },
      permissions: { query: async () => ({ state: permission }) },
      mediaDevices: {},
    },
    window: {
      SpeechRecognition: class {
        start() { recognizers.push(this); this.onstart(); }
        stop() { this.onend(); }
      },
    },
    chrome: {
      runtime: { getURL: path => "chrome-extension://doit/" + path },
      storage: { local: { get: async () => ({}) }, session: { get: async () => ({}) } },
      windows: {
        create: async options => {
          if (failWindow) throw new Error("Popup unavailable");
          windows.push(options);
        },
        getCurrent: async () => ({ type: "popup" }),
        getLastFocused: async () => ({ id: 12 }),
        update: async () => {},
      },
      tabs: { create: async options => tabs.push(options) },
    },
  });
  vm.runInContext(readFileSync(join(__dirname, "..", file), "utf8"), context);
  await new Promise(resolve => setImmediate(resolve));
  return { elements, windows, tabs, recognizers, context, timers };
}

test("the mic opens a focused extension permission window for new and blocked users", async () => {
  for (const permission of ["prompt", "denied"]) {
    const { elements, windows, recognizers } = await load("popup.js", { permission });
    assert.equal(windows.length, 0);
    await elements.micButton.click();
    assert.equal(windows[0].url, setupUrl);
    assert.equal(windows[0].type, "popup");
    assert.equal(windows[0].focused, true);
    assert.equal(recognizers.length, 0);
    assert.equal(elements.micButton.disabled, false);
  }
});

test("if the window cannot open the mic falls back to a tab", async () => {
  const { elements, tabs } = await load("popup.js", { failWindow: true });
  await elements.micButton.click();
  assert.equal(tabs[0].url, setupUrl);
});

test("granted access starts dictation directly and sends the final transcript once", async () => {
  const { elements, recognizers, context, windows } = await load("popup.js", { permission: "granted" });
  const tasks = [];
  context.runTask = () => tasks.push(elements.taskInput.value);
  elements.taskInput.value = "Find";
  await elements.micButton.click();
  const [recognition] = recognizers;
  recognition.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "this item" } }] });
  await elements.micButton.click();
  recognition.onend();
  assert.deepEqual(tasks, ["Find this item"]);
  assert.equal(windows.length, 0);
  assert.equal(elements.taskInput.readOnly, false);
});

const heard = (transcript, isFinal = true) => ({ resultIndex: 0, results: [{ isFinal, 0: { transcript } }] });

test("hands-free voice sends each request after a pause and keeps listening", async () => {
  const { elements, recognizers, context, timers } = await load("popup.js", { permission: "granted" });
  const tasks = [];
  context.runTask = request => tasks.push(request);
  await elements.micButton.click();
  const [recognition] = recognizers;
  assert.equal(recognition.continuous, true);
  recognition.onresult(heard("open the first"));
  recognition.onresult(heard("article"));
  assert.deepEqual(tasks, []);
  timers.forEach(timer => timer.run());
  assert.deepEqual(tasks, ["open the first article"]);

  // Chrome ends long sessions by itself. Silence must not switch the mic off.
  recognition.onerror({ error: "no-speech" });
  recognition.onend();
  assert.equal(elements.taskInput.readOnly, true);
  timers.at(-1).run();
  assert.equal(recognizers.length, 2);
  recognition.onresult(heard("now scroll down"));
  timers.at(-1).run();
  assert.deepEqual(tasks, ["open the first article", "now scroll down"]);

  await elements.micButton.click();
  assert.equal(elements.taskInput.readOnly, false);
  assert.equal(tasks.length, 2);
});

test("hands-free voice switches off after a minute of silence or repeated failures", async () => {
  for (const idle of [true, false]) {
    const { elements, recognizers, context, timers } = await load("popup.js", { permission: "granted" });
    let now = 1000;
    context.Date = { now: () => now };
    await elements.micButton.click();
    for (let i = 0; i < (idle ? 1 : 3); i++) {
      if (idle) now += 61000;
      recognizers.at(-1).onend();
      if (timers.length) timers.at(-1).run();
    }
    assert.equal(elements.taskInput.readOnly, false);
    assert.match(elements.status.textContent, idle ? /minute of silence/ : /turn it back on/);
  }
});

test("saying stop interrupts a running task before the sentence ends", async () => {
  const { elements, recognizers, context } = await load("popup.js", { permission: "granted" });
  let stops = 0;
  context.stopTask = () => { stops += 1; };
  await elements.micButton.click();
  recognizers[0].onresult(heard("stop", false));
  assert.equal(stops, 0);
  vm.runInContext("isTaskRunning = true", context);
  recognizers[0].onresult(heard("stop the music", false));
  assert.equal(stops, 0);
  recognizers[0].onresult(heard("Stop.", false));
  assert.equal(stops, 1);
});

test("a speech permission error opens setup without sending a partial request", async () => {
  const { elements, recognizers, context, windows } = await load("popup.js", { permission: "granted" });
  context.runTask = () => assert.fail("must not send a task");
  await elements.micButton.click();
  const [recognition] = recognizers;
  recognition.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "unfinished" } }] });
  recognition.onerror({ error: "not-allowed" });
  recognition.onend();
  assert.equal(windows.length, 1);
  assert.match(elements.status.textContent, /setup window/);
  assert.equal(elements.taskInput.readOnly, false);
});

test("setup requests audio only on click and releases every track", async () => {
  const { elements, context } = await load("microphone.js");
  let stopped = 0;
  context.navigator.mediaDevices.getUserMedia = async constraints => {
    assert.deepEqual(structuredClone(constraints), { audio: true });
    return { getTracks: () => [1, 2].map(() => ({ stop() { stopped++; } })) };
  };
  assert.equal(elements.done.hidden, true);
  await elements.allow.click();
  assert.equal(stopped, 2);
  assert.equal(elements.done.hidden, false);
  assert.equal(elements.allow.hidden, true);
});

test("denial shows the correct system help and a working retry", async () => {
  for (const platform of ["macOS", "Windows"]) {
    const { elements, context, tabs } = await load("microphone.js", { platform });
    context.navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Denied", "NotAllowedError"); };
    await elements.allow.click();
    assert.equal(elements.help.hidden, false);
    assert.match(elements.systemHelp.textContent, platform === "macOS" ? /Mac/ : /Windows/);
    assert.equal(elements.allow.disabled, false);
    await elements.settings.click();
    assert.equal(tabs[0].url, "chrome://settings/content/microphone");
    context.navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
    await elements.allow.click();
    assert.equal(elements.help.hidden, true);
    assert.equal(elements.done.hidden, false);
  }
});

test("a continuous recognizer that never fires end still shuts down after silence", async () => {
  const { elements, recognizers, context, timers } = await load("popup.js", { permission: "granted" });
  let now = 1000;
  context.Date = { now: () => now };
  await elements.micButton.click();
  let aborted = false;
  recognizers[0].abort = () => { aborted = true; };
  now += 60000;
  timers.find(timer => timer.delay === 60000).run();
  assert.ok(aborted);
  assert.equal(elements.taskInput.readOnly, false);
  assert.match(elements.status.textContent, /minute of silence/);
});

test("speech uses the saved Indian locale in either voice mode and supports browser language", async () => {
  for (const [preference, language] of [[undefined, "en-IN"], ["mr-IN", "mr-IN"], ["hi-IN", "hi-IN"], ["browser", "en-GB"]]) {
    const { context, elements, recognizers } = await load("popup.js", { permission: "granted" });
    context.navigator.language = "en-GB";
    context.chrome.storage.local.get = async () => ({ doitSpeechLanguage: preference });
    if (preference === "mr-IN") vm.runInContext('voiceMode = "single"', context);
    await elements.micButton.click();
    assert.equal(recognizers[0].lang, language);
    assert.equal(recognizers[0].continuous, preference !== "mr-IN");
  }
});

test("on-device mode only starts when the language pack is installed", async () => {
  for (const state of ["available", "downloadable", "downloading", "unavailable", "unsupported"]) {
    const { context, elements, recognizers } = await load("popup.js", { permission: "granted" });
    context.chrome.storage.local.get = async () => ({ doitSpeechLanguage: "hi-IN", doitLocalSpeech: true });
    const api = context.window.SpeechRecognition;
    if (state !== "unsupported") {
      api.prototype.processLocally = false;
      api.available = async options => {
        assert.deepEqual(structuredClone(options), { langs: ["hi-IN"], processLocally: true });
        return state;
      };
    }
    await elements.micButton.click();
    if (state === "available") {
      assert.equal(recognizers[0].processLocally, true);
    } else {
      assert.equal(recognizers.length, 0);
      assert.match(elements.status.textContent, /On-device speech for hi-IN/);
    }
  }
});
