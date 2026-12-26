const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const popup = readFileSync(join(__dirname, "../popup.js"), "utf8");
const url = "https://example.org/start";
const control = { label: "Details", role: "button", scope: "main", context: "", kind: "control", href: "" };
const page = { title: "Example", url, text: "Details", scrollY: 0, interactions: [control] };
const click = { type: "click_element", targetName: control.label, targetRole: control.role, reason: "Show the details" };

async function setup({ pages, action, task = "Show details", onMessage, onWait, guideMode = false }) {
  const element = () => ({
    addEventListener() {}, append() {}, replaceChildren() {},
    classList: { contains: () => false, toggle() {} }, style: { setProperty() {} },
  });
  const elements = { guideMode: { getAttribute: () => String(guideMode) } };
  const tab = { id: 7, status: "complete", url };
  const waits = [];
  const messages = [];
  const savedLogs = [];
  const proposals = [action, { type: "answer", answer: "Done" }];
  let nextId = 0;
  const context = vm.createContext({
    URL, crypto: { randomUUID: () => String(++nextId) },
    document: {
      getElementById: id => elements[id] ??= element(),
      createElement: element, body: element(), documentElement: element(),
    },
    setTimeout(callback, delay) {
      waits.push(delay);
      onWait?.(tab, elements);
      callback();
    },
    chrome: {
      storage: {
        session: { get: async () => ({}), set: async () => {} },
        local: { get: async () => ({}), set: async data => savedLogs.push(data.doitConversationLogs[0]) },
      },
      tabs: { query: async () => [tab], get: async () => tab },
      permissions: { contains: async () => true },
      runtime: {
        sendMessage(message, callback) {
          messages.push(structuredClone(message));
          if (onMessage?.(message, tab, elements, callback)) return;
          if (message.type === "DOIT_CAPTURE_PAGE") callback({ page: pages.shift() });
          else if (message.type === "DOIT_ASK_MODEL") callback({ proposal: proposals.shift() });
          else callback({ ok: true });
        },
      },
    },
  });
  vm.runInContext(readFileSync(join(__dirname, '../choice-match.js'), 'utf8'), context);
  vm.runInContext(popup, context);
  await new Promise(resolve => setImmediate(resolve));
  elements.taskInput.value = task;
  return { context, elements, waits, messages, savedLogs };
}

async function run(options) {
  const { context, elements, waits, messages, savedLogs } = await setup(options);
  await context.runTask();
  return {
    waits, savedLogs, status: elements.status.textContent,
    models: messages.filter(item => item.type === "DOIT_ASK_MODEL"),
    types: messages.map(item => item.type),
  };
}

test("a quick click is verified once and persists one log per chat update", async () => {
  const expanded = { ...page, interactions: [{ ...control, expanded: "true" }] };
  const { waits, types, models, savedLogs } = await run({ action: click, pages: [page, expanded] });
  assert.deepEqual(waits, [180]);
  assert.deepEqual(types, [
    "DOIT_CAPTURE_PAGE", "DOIT_ASK_MODEL", "DOIT_CLICK_ELEMENT", "DOIT_CAPTURE_PAGE", "DOIT_ASK_MODEL",
  ]);
  assert.match(models[1].history.at(-1).result, /selected or expanded state/);
  assert.equal(savedLogs.length, savedLogs.at(-1).chat.length);
  assert.equal(savedLogs.at(-1).events.at(-1), "Done");
});

test("a slow click gets another local snapshot before asking the model again", async () => {
  const result = await run({ action: click, pages: [page, page, { ...page, text: "New details" }] });
  assert.deepEqual(result.waits, [180, 620]);
  assert.equal(result.models[1].page.text, "New details");
  assert.equal(result.types.filter(type => type === "DOIT_CLICK_ELEMENT").length, 1);
});

test("a pending navigation waits for the destination before capturing", async () => {
  const destination = { ...page, url: "https://example.org/details" };
  const result = await run({
    action: click, pages: [page, destination],
    onMessage(message, tab) {
      if (message.type === "DOIT_CLICK_ELEMENT") tab.pendingUrl = destination.url;
    },
    onWait(tab) {
      if (tab.ticks === 2) {
        tab.url = tab.pendingUrl;
        delete tab.pendingUrl;
      }
      tab.ticks = (tab.ticks || 0) + 1;
    },
  });
  assert.deepEqual(result.waits, [180, 620, 100]);
  assert.equal(result.models[1].page.url, destination.url);
});

test("scroll completion needs no second wait", async () => {
  const result = await run({
    task: "Scroll down to the details", pages: [page, { ...page, scrollY: 450 }],
    action: { type: "scroll", direction: "down", reason: "Scroll down" },
  });
  assert.deepEqual(result.waits, []);
  assert.match(result.models[1].history.at(-1).result, /page scrolled/);
});

test("a late playback signal avoids a second Play click", async () => {
  const player = { ...page, interactions: [{ ...control, label: "Play" }], media: [{ playing: false }] };
  const result = await run({
    task: "Play the clip", action: { ...click, targetName: "Play" },
    pages: [player, player, { ...player, media: [{ playing: true }] }],
  });
  assert.equal(result.types.filter(type => type === "DOIT_CLICK_ELEMENT").length, 1);
  assert.match(result.models[1].history.at(-1).result, /started playback/);
});

test("an unchanged form receives only one submission", async () => {
  const formPage = { ...page, forms: [{ index: 0, action: url, method: "POST", submittable: true }] };
  const result = await run({
    task: "Submit this form", action: { type: "submit_form", formIndex: 0, reason: "Submit" },
    pages: [formPage, formPage, formPage],
  });
  assert.deepEqual(result.waits, [3000, 180, 620]);
  assert.equal(result.types.filter(type => type === "DOIT_SUBMIT_FORM").length, 1);
  assert.match(result.models[1].history.at(-1).result, /no visible confirmation/);
});

test("quick and delayed fields are both verified before deciding to retry", async () => {
  const field = { index: 0, label: "Color", formIndex: 0, autoFill: true };
  const formPage = { ...page, fields: [field], forms: [{ index: 0, submittable: true, fields: [0] }] };
  const filled = { ...formPage, fields: [{ ...field, currentValue: "Blue" }] };
  const action = { type: "fill_field", fieldIndex: 0, value: "Blue", reason: "Fill color" };
  for (const delayed of [false, true]) {
    const result = await run({
      task: "Complete the form with color Blue", action,
      pages: delayed ? [formPage, formPage, filled] : [formPage, filled],
    });
    assert.deepEqual(result.waits, delayed ? [80, 270] : [80]);
    assert.equal(result.types.filter(type => type === "DOIT_FILL_FIELD").length, 1);
    assert.match(result.models[1].history.at(-1).result, /contains the requested value/);
  }
});

test("a changed origin or revoked consent stops the next model request", async () => {
  const redirected = { ...page, url: "https://elsewhere.example/" };
  const outside = await run({ action: click, pages: [page, redirected] });
  assert.equal(outside.models.length, 1);
  assert.match(outside.status, /left the original site/);

  const revoked = await run({
    action: click, pages: [page],
    onWait(tab, elements) { elements.pageConsent.checked = false; },
  });
  assert.equal(revoked.types.at(-1), "DOIT_CLICK_ELEMENT");
  assert.match(revoked.status, /access is off/);
});

test("Stop discards a late model action without logging a failure", async () => {
  let lateReply;
  const { context, elements, messages, savedLogs } = await setup({
    pages: [page],
    onMessage(message, tab, elements, callback) {
      if (message.type !== "DOIT_ASK_MODEL") return;
      lateReply = callback;
      return true;
    },
  });
  const running = context.runTask();
  await new Promise(resolve => setImmediate(resolve));
  await context.stopTask();
  assert.equal(vm.runInContext("isTaskRunning", context), false);
  assert.equal(messages.at(-1).type, "DOIT_STOP_TASK");
  assert.ok(messages[1].runId);
  assert.equal(messages.at(-1).runId, messages[1].runId);
  lateReply({ proposal: click });
  await running;
  assert.equal(messages.length, 3);
  assert.match(elements.status.textContent, /stopped/i);
  assert.equal(elements.proposalSection.hidden, true);
  assert.equal(savedLogs.at(-1).chat.length, 1);
});

test("a typed replacement waits for the dispatched action and starts fresh on the same tab", async () => {
  let finishClick;
  const { context, elements, messages, savedLogs } = await setup({
    pages: [page, page], action: click,
    onMessage(message, tab, elements, callback) {
      if (message.type !== "DOIT_CLICK_ELEMENT") return;
      finishClick = callback;
      return true;
    },
  });
  const running = context.runTask();
  await new Promise(resolve => setImmediate(resolve));
  context.chrome.tabs.query = async () => [{ id: 99, url }];
  elements.taskInput.value = "Summarize this page instead";
  const replacement = context.runTask();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.at(-1).type, "DOIT_STOP_TASK");
  finishClick({ error: "Task stopped." });
  await Promise.all([running, replacement]);
  assert.deepEqual(messages.map(message => message.type), [
    "DOIT_CAPTURE_PAGE", "DOIT_ASK_MODEL", "DOIT_CLICK_ELEMENT", "DOIT_STOP_TASK",
    "DOIT_CAPTURE_PAGE", "DOIT_ASK_MODEL",
  ]);
  assert.equal(messages[4].tabId, 7);
  assert.equal(messages[5].task, "Summarize this page instead");
  assert.notEqual(messages[1].runId, messages[5].runId);
  assert.deepEqual(messages[5].history, []);
  assert.equal(savedLogs.some(log => log.chat.some(message => message.error)), false);
  assert.equal(savedLogs.at(-1).chat.at(-1).text, "Done");
});

test("an approved field uses the same stop guard and cannot be sent twice", async () => {
  let finishFill;
  const { context, elements, messages, savedLogs } = await setup({
    action: { type: "fill_field", fieldIndex: 0, value: "Blue", reason: "Fill color" },
    pages: [{ ...page, fields: [{ index: 0, label: "Color", formIndex: -1 }] }],
    onMessage(message, tab, elements, callback) {
      if (message.type !== "DOIT_FILL_FIELD") return;
      finishFill = callback;
      return true;
    },
  });
  await context.runTask();
  assert.equal(elements.proposalSection.hidden, false);
  const approval = context.approveStep();
  await context.approveStep();
  await new Promise(resolve => setImmediate(resolve));
  const stopped = context.stopTask();
  finishFill({ error: "Task stopped." });
  await Promise.all([approval, stopped]);
  assert.equal(messages.filter(message => message.type === "DOIT_FILL_FIELD").length, 1);
  assert.equal(messages.at(-1).runId, messages.at(-2).runId);
  assert.equal(elements.proposalSection.hidden, true);
  assert.equal(savedLogs.some(log => log.chat.some(message => message.error)), false);
});

test("Guide me only points at a verified control, never an actionable model response", async () => {
  const pointed = await run({ pages: [page], action: click, guideMode: true });
  assert.equal(pointed.models[0].guideMode, true);
  assert.deepEqual(pointed.types, ["DOIT_CAPTURE_PAGE", "DOIT_ASK_MODEL", "DOIT_POINT_ELEMENT"]);
  for (const type of ["scroll", "fill_field", "search", "submit_form"]) {
    const blocked = await run({ pages: [page], action: { type }, guideMode: true });
    assert.deepEqual(blocked.types, ["DOIT_CAPTURE_PAGE", "DOIT_ASK_MODEL"]);
    assert.match(blocked.status, /No action/);
  }
});

test("a follow-up keeps its context on the same site but never carries it to another", async () => {
  const pages = [page, page, { ...page, url: "https://other.example/" }];
  const { context, elements, messages } = await setup({
    pages, action: { type: "answer", answer: "Found two results" }, task: "Find shoes",
    onMessage(message, tab, elements, callback) {
      if (message.type !== "DOIT_ASK_MODEL") return;
      callback({ proposal: { type: "answer", answer: "Found two results" } });
      return true;
    },
  });
  await context.runTask();
  await context.runTask("Open the second one");
  const tab = { id: 7, url: "https://other.example/" };
  context.chrome.tabs.query = async () => [tab];
  context.chrome.tabs.get = async () => tab;
  await context.runTask("Summarize this");
  const models = messages.filter(item => item.type === "DOIT_ASK_MODEL");
  assert.deepEqual(models.map(item => item.earlier), [
    [], [{ request: "Find shoes", outcome: "Found two results" }], [],
  ]);
  assert.equal(vm.runInContext("taskState.chat.length", context), 2);
});

test("a task paused at the action limit continues only when asked", async () => {
  let scrollY = 0;
  const { context, elements, messages } = await setup({
    pages: [], task: "Find the footer",
    onMessage(message, tab, elements, callback) {
      if (message.type === "DOIT_CAPTURE_PAGE") callback({ page: { ...page, scrollY: scrollY += 100 } });
      else if (message.type === "DOIT_ASK_MODEL") callback({ proposal: { type: "scroll", direction: "down", reason: "Look" } });
      else return;
      return true;
    },
  });
  const scrolls = () => messages.filter(item => item.type === "DOIT_SCROLL").length;
  await context.runTask();
  assert.equal(scrolls(), 10);
  assert.match(elements.status.textContent, /Paused/);
  await context.runTask("continue");
  assert.equal(scrolls(), 20);
  assert.equal(messages.at(-1).task, "Find the footer");
  assert.ok(messages.at(-1).history.length);
});

test("plain scrolling and stop phrases never call the model", async () => {
  const { context, elements, messages } = await setup({ pages: [], task: "Scroll down a bit." });
  await context.runTask();
  await context.runTask("stop");
  assert.deepEqual(messages.map(item => item.type), ["DOIT_SCROLL"]);
  assert.equal(elements.status.textContent, "Stopped.");
});

test("a step is discarded after the user acts on the page, but mouse movement only delays it", async () => {
  for (const acted of [true, false]) {
    let reads = 0;
    const result = await run({
      pages: [], action: click,
      onMessage(message, tab, elements, callback) {
        if (message.type === "DOIT_CAPTURE_PAGE") callback({ page: { ...page }, userInput: reads ? "a:1" : "a:0" });
        else if (message.type === "DOIT_USER_INPUT") callback({ key: acted ? "a:1" : "a:0", idle: reads++ ? 5000 : 100 });
        else return;
        return true;
      },
    });
    assert.deepEqual(result.types.slice(0, 4), ["DOIT_CAPTURE_PAGE", "DOIT_ASK_MODEL", "DOIT_USER_INPUT", "DOIT_USER_INPUT"]);
    assert.equal(result.types.includes("DOIT_CLICK_ELEMENT"), !acted);
    if (acted) assert.match(result.models[1].history.at(-1).result, /Nothing was done/);
  }
});

test("stopping during the review time prevents a form submission", async () => {
  const formPage = { ...page, forms: [{ index: 0, action: url, method: "POST", submittable: true }] };
  let context;
  const setupResult = await setup({
    task: "Submit this form", pages: [formPage],
    action: { type: "submit_form", formIndex: 0, reason: "Submit" },
    onWait() { context.stopTask(); },
  });
  context = setupResult.context;
  await context.runTask();
  assert.equal(setupResult.messages.some(item => item.type === "DOIT_SUBMIT_FORM"), false);
});

test("a spoken request waits for a click before asking Chrome for site access", async () => {
  for (const [active, granted] of [[false, true], [true, true], [false, false]]) {
    const { context, elements, messages } = await setup({
      pages: [page], action: { type: "answer", answer: "Done" },
    });
    let clicked = false;
    context.navigator = { userActivation: { isActive: active } };
    context.chrome.permissions = {
      contains: async () => false,
      request: async () => {
        if (!clicked) throw new Error("This function must be called during a user gesture");
        return granted;
      },
    };
    const running = context.runTask();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(elements.allowSiteButton.hidden, false);
    assert.match(elements.status.textContent, /example\.org/);
    assert.equal(messages.length, 0);
    clicked = true;
    elements.allowSiteButton.onclick();
    await running;
    assert.equal(elements.allowSiteButton.hidden, true);
    assert.equal(messages.some(item => item.type === "DOIT_ASK_MODEL"), granted);
  }
});

test("giving up leads to a search, a settled result page and the closest repeated link", async () => {
  const field = { index: 0, label: "search_query", formIndex: 0, searchable: true };
  const home = { ...page, fields: [field], forms: [{ index: 0, action: url, searchable: true, submittable: true, fields: [0] }] };
  const link = { label: "shreeman legend live", role: "link", scope: "main", context: "", kind: "same-site-link", href: url + "/channel" };
  const results = { ...home, url: url + "?q=1", text: "x".repeat(900), interactions: [link, { ...link, context: "9k watching" }, link] };
  const loading = { ...home, url: results.url };
  const channel = { ...home, url: link.href, text: "Channel" };
  const captures = [home, home, loading, results];
  const replies = [
    { type: "answer", answer: "I can't find it. Please search yourself.", outcome: "blocked" },
    { type: "search", fieldIndex: 0, value: "Shriman Legend", reason: "Search" },
    { type: "click_element", targetName: link.label, targetRole: "link", targetScope: "wrong", reason: "Open it" },
    { type: "answer", answer: "Opened shreeman legend live.", outcome: "done" },
  ];
  let clicked = false;
  const { context, messages } = await setup({
    pages: [], task: "Open the Shriman Legend channel",
    onMessage(message, tab, elements, callback) {
      if (message.type === "DOIT_CAPTURE_PAGE") callback({ page: clicked ? channel : captures.length > 1 ? captures.shift() : captures[0] });
      else if (message.type === "DOIT_ASK_MODEL") callback({ proposal: replies.shift() });
      else if (message.type === "DOIT_SEARCH") callback({ ok: true, submitted: true });
      else if (message.type === "DOIT_CLICK_ELEMENT") { clicked = true; callback({ ok: true }); }
      else return;
      return true;
    },
  });
  await context.runTask();
  const models = messages.filter(item => item.type === "DOIT_ASK_MODEL");
  assert.equal(models.length, 4);
  assert.match(models[1].history.at(-1).result, /fieldIndex 0/);
  assert.equal(models[2].page.text.length, 900);
  assert.equal(messages.find(item => item.type === "DOIT_CLICK_ELEMENT").href, link.href);
});

test("a blocked answer ends the task after one search hint, and identical buttons stay ambiguous", async () => {
  const field = { index: 0, label: "Search", formIndex: -1, searchable: true };
  const blocked = { type: "answer", answer: "Not possible", outcome: "blocked" };
  const { context, messages } = await setup({
    pages: [], task: "Delete my account",
    onMessage(message, tab, elements, callback) {
      if (message.type === "DOIT_CAPTURE_PAGE") callback({ page: { ...page, fields: [field] } });
      else if (message.type === "DOIT_ASK_MODEL") callback({ proposal: blocked });
      else return;
      return true;
    },
  });
  await context.runTask();
  assert.deepEqual(messages.filter(item => !/CAPTURE/.test(item.type)).map(item => item.type), ["DOIT_ASK_MODEL", "DOIT_ASK_MODEL"]);
  const twice = { interactions: [control, { ...control }] };
  assert.equal(context.resolveClickTarget(click, twice).control, null);
  const short = context.resolveClickTarget({ ...click, targetName: "Deta" }, page);
  assert.equal(short.control, null);
});

test("a whole form is filled in one step, by meaning of its options, leaving consent to the user", async () => {
  const fields = [
    { index: 0, label: "Name", type: "text", formIndex: 0, autoFill: true, options: [] },
    { index: 1, label: "Topic", type: "select", formIndex: 0, autoFill: true, options: [{ label: "Billing", value: "b1" }] },
    { index: 2, label: "I agree", type: "checkbox", formIndex: 0, autoFill: true, userOnly: true, options: [] },
  ];
  const formPage = { ...page, fields, forms: [{ index: 0, submittable: true, fields: [0, 1, 2] }] };
  const filled = { ...formPage, fields: [{ ...fields[0], currentValue: "Asha" }, { ...fields[1], currentValue: "Billing" }, fields[2]] };
  const { context, messages } = await setup({
    task: "Fill in this form", pages: [formPage, filled],
    action: { type: "fill_form", reason: "Fill", fields: [
      { fieldIndex: 0, value: "Asha" }, { fieldIndex: 1, value: "billing" }, { fieldIndex: 2, value: "true" },
    ] },
  });
  await context.runTask();
  const [sent] = messages.filter(item => item.type === "DOIT_FILL_FORM");
  assert.deepEqual(sent.fields.map(item => item.value), ["Asha", "b1"]);
  assert.match(messages.at(-1).history.at(-1).result, /Filled 2 of 2.*I agree/);
});

test("a Send control outside a form waits for approval and is pressed once", async () => {
  const send = { ...control, label: "Send", review: true };
  const { context, elements, messages } = await setup({
    task: "Send it", pages: [{ ...page, interactions: [send] }], action: { ...click, targetName: "Send" },
  });
  await context.runTask();
  const clicks = () => messages.filter(item => item.type === "DOIT_CLICK_ELEMENT");
  assert.equal(clicks().length, 0);
  assert.equal(elements.proposalSection.hidden, false);
  await context.approveStep();
  await context.approveStep();
  assert.equal(clicks().length, 1);
  assert.equal(clicks()[0].approved, true);
});

function taskWorker() {
  const event = { addListener() {} };
  const settings = { doitProvider: "ollama", doitBaseUrl: "http://localhost:11434", doitModel: "local" };
  const context = vm.createContext({
    URL, AbortController, AbortSignal,
    chrome: {
      action: { onClicked: event }, commands: { onCommand: event },
      tabs: { get: async () => ({ url }) },
      runtime: { onInstalled: event, onStartup: event, onMessage: event },
      storage: {
        onChanged: event, local: { get: async () => settings }, session: { get: async () => ({}) },
      },
      permissions: { contains: async () => true },
    },
    importScripts(...files) {
      for (const file of files) vm.runInContext(readFileSync(join(__dirname, "..", file), "utf8"), context);
    },
  });
  context.importScripts("background.js");
  return context;
}

test("the worker aborts only the matching in-flight model fetch", async () => {
  const context = taskWorker();
  let signal;
  context.fetch = (url, init) => {
    signal = init.signal;
    return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  };
  const request = context.handleMessage({ type: "DOIT_ASK_MODEL", task: "Show details", page, runId: "one" });
  await new Promise(resolve => setImmediate(resolve));
  await context.handleMessage({ type: "DOIT_STOP_TASK", runId: "two" });
  assert.equal(signal.aborted, false);
  await context.handleMessage({ type: "DOIT_STOP_TASK", runId: "one" });
  await assert.rejects(request, /Task stopped/);
  assert.equal(signal.aborted, true);
  assert.equal(vm.runInContext("inFlightTasks.size", context), 0);
});

test("stopping during access checks prevents dispatching a pending form submission", async () => {
  const context = taskWorker();
  let injected = false;
  context.chrome.scripting = { executeScript: () => { injected = true; } };
  const request = context.handleMessage({
    type: "DOIT_SUBMIT_FORM", tabId: 7, runId: "pending", formIndex: 0, formMethod: "POST", formAction: url,
  });
  await context.handleMessage({ type: "DOIT_STOP_TASK", runId: "pending" });
  await assert.rejects(request, { name: "AbortError" });
  assert.equal(injected, false);
});

test("an unexpected submit proposal cannot send a fill-only or negative request", async () => {
  const formPage = { ...page, forms: [{ index: 0, action: url, method: "POST", submittable: true }] };
  for (const task of ["Fill the form", "Fill it but don't submit", "Where is Submit?", 'Write "Thanks and send it"']) {
    const result = await run({
      task, pages: [formPage], action: { type: "submit_form", formIndex: 0, reason: "Submit" },
    });
    assert.ok(!result.types.includes("DOIT_SUBMIT_FORM"), task);
    assert.deepEqual(result.waits, []);
  }
});

test("using the page during submission review cancels the pending submission", async () => {
  const formPage = { ...page, forms: [{ index: 0, action: url, method: "POST", submittable: true }] };
  let edits = 0;
  const result = await run({
    task: "Fill in my name and submit the form",
    pages: [], action: { type: "submit_form", formIndex: 0, reason: "Submit" },
    onWait() { edits++; },
    onMessage(message, tab, elements, callback) {
      if (message.type === "DOIT_CAPTURE_PAGE") callback({ page: formPage, userInput: "doc:0" });
      else if (message.type === "DOIT_USER_INPUT") callback({ key: "doc:" + edits, idle: 4000 });
      else return false;
      return true;
    },
  });
  assert.deepEqual(result.waits, [3000]);
  assert.ok(!result.types.includes("DOIT_SUBMIT_FORM"));
});

test("a misspelled lookup request selects a customer without a model, page search or submission", async () => {
  const fields = ["Consignor", "Consignee"].map((label, index) => ({
    index, label, type: "combobox", formIndex: -1, autoFill: false, options: [], currentValue: "",
  }));
  const before = { ...page, fields };
  const after = { ...page, fields: [{ ...fields[0], currentValue: "Fortunate Logistics" }, fields[1]] };
  const { context, messages } = await setup({
    task: "Selet consinor Fortuante", pages: [before, after],
    onMessage(message, tab, elements, callback) {
      if (message.type !== "DOIT_FILL_FORM") return false;
      callback({ results: [{ label: "Consignor", selected: "Fortunate Logistics" }] });
      return true;
    },
  });
  await context.runTask();
  assert.deepEqual(messages.map(message => message.type), ["DOIT_CAPTURE_PAGE", "DOIT_FILL_FORM", "DOIT_CAPTURE_PAGE"]);
  assert.deepEqual(messages[1].fields, [{ fieldIndex: 0, label: "Consignor", value: "Fortuante" }]);
  assert.match(vm.runInContext("taskState.chat.at(-1).text", context), /Selected “Fortunate Logistics” for Consignor/);
});

test("a model search proposal for a dropdown resolves as a selection, never as a search submission", async () => {
  const field = { index: 0, label: "Consignor", type: "combobox", autoFill: true, options: [] };
  const result = await run({
    task: "Please look up the consignor and select Fortunate",
    pages: [{ ...page, fields: [field] }, { ...page, fields: [{ ...field, currentValue: "Fortunate" }] }],
    action: { type: "search", fieldIndex: 0, value: "Fortunate", reason: "Find customer" },
  });
  assert.ok(result.types.includes("DOIT_FILL_FORM"));
  assert.ok(!result.types.includes("DOIT_SEARCH"));
  assert.ok(!result.types.includes("DOIT_SUBMIT_FORM"));
});

test("Guide me never takes the direct dropdown shortcut", async () => {
  const result = await run({
    task: "Select Consignor Fortunate", guideMode: true,
    pages: [{ ...page, fields: [{ index: 0, label: "Consignor", type: "combobox" }] }],
    action: { type: "answer", answer: "Choose Consignor" },
  });
  assert.deepEqual(result.types, ["DOIT_CAPTURE_PAGE", "DOIT_ASK_MODEL"]);
});

test("Hindi and Marathi stop and scroll commands do not call the chat model", async () => {
  for (const [task, direction] of [["नीचे स्क्रॉल करो।", "down"], ["वर स्क्रोल करा", "up"], ["khali scroll kar", "down"], ["upar scroll karo", "up"]]) {
    const { context, messages } = await setup({ task, pages: [] });
    await context.runTask();
    assert.deepEqual(messages.map(message => message.type), ["DOIT_SCROLL"]);
    assert.equal(messages[0].direction, direction);
  }
  for (const task of ["थांबा", "रुको।", "ruk jao"]) {
    const result = await run({ task, pages: [] });
    assert.deepEqual(result.types, []);
    assert.equal(result.status, "Stopped.");
  }
});

test("exact clicks, highlights and text assignments use zero model requests and keep verification", async () => {
  const expanded = { ...page, interactions: [{ ...control, expanded: "true" }] };
  const clicked = await run({ task: "Click Details", pages: [page, expanded] });
  assert.deepEqual(clicked.types, ["DOIT_CAPTURE_PAGE", "DOIT_CLICK_ELEMENT", "DOIT_CAPTURE_PAGE"]);
  assert.match(clicked.savedLogs.at(-1).chat.at(-1).text, /Verified/);
  const guide = await run({ task: "Open Details", guideMode: true, pages: [page] });
  assert.deepEqual(guide.types, ["DOIT_CAPTURE_PAGE", "DOIT_POINT_ELEMENT"]);
  const field = { index: 7, label: "City", type: "text", options: [] };
  const cityPage = { ...page, fields: [field] };
  for (const task of ["Fill City with Pune", "Type Pune into City"]) {
    const { messages, context } = await setup({ task, pages: [cityPage, { ...page, fields: [{ ...field, currentValue: "Pune" }] }] });
    await context.runTask();
    assert.deepEqual(messages.map(item => item.type), ["DOIT_CAPTURE_PAGE", "DOIT_FILL_FORM", "DOIT_CAPTURE_PAGE"]);
    assert.equal(messages[1].fields[0].value, "Pune");
    assert.equal(vm.runInContext("taskState.usage.requests", context), 0);
  }
});

test("ambiguous, compound and reviewed actions never bypass their checks", async () => {
  const answer = { type: "answer", answer: "Choose one" };
  const ambiguous = await run({ task: "Click Details", pages: [{ ...page, interactions: [control, control] }], action: answer });
  assert.equal(ambiguous.models.length, 1);
  const compound = await run({ task: "Click Details then summarize", pages: [page], action: answer });
  assert.equal(compound.models.length, 1);
  const { context, messages, elements } = await setup({
    task: "Click Send", pages: [{ ...page, interactions: [{ ...control, label: "Send", review: true }] }],
  });
  await context.runTask();
  assert.deepEqual(messages.map(item => item.type), ["DOIT_CAPTURE_PAGE"]);
  assert.equal(elements.proposalSection.hidden, false);
});

test("a unique search-only form can submit a direct query without a model", async () => {
  const home = { ...page, fields: [{ index: 0, label: "Search", formIndex: 0, searchable: true }],
    forms: [{ index: 0, action: url, searchable: true, submittable: true, fields: [0] }] };
  const results = { ...home, text: "Pune branch and shipment results".repeat(30) };
  let searched = false;
  const result = await run({
    pages: [], task: "Search for Pune",
    onMessage(message, tab, elements, callback) {
      if (message.type === "DOIT_CAPTURE_PAGE") callback({ page: searched ? results : home });
      else if (message.type === "DOIT_SEARCH") {
        assert.equal(message.value, "Pune");
        searched = true;
        callback({ submitted: true });
      } else return false;
      return true;
    },
  });
  assert.equal(result.models.length, 0);
  assert.equal(result.types.filter(type => type === "DOIT_SEARCH").length, 1);
});

test("usage totals combine model steps and reset on the next local request", async () => {
  let calls = 0;
  const { context } = await setup({
    pages: [page, { ...page, text: "changed" }], task: "Show details",
    onMessage(message, tab, elements, callback) {
      if (message.type !== "DOIT_ASK_MODEL") return false;
      callback({ proposal: calls++ ? { type: "answer", answer: "Done" } : click, usage: { input: 40, output: 7 } });
      return true;
    },
  });
  await context.runTask();
  const usage = () => structuredClone(vm.runInContext("taskState.usage", context));
  assert.deepEqual(usage(), { requests: 2, reported: 2, input: 80, output: 14 });
  await context.runTask("scroll down");
  assert.equal(usage().requests, 0);
});
