const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(join(__dirname, "../background.js"), "utf8");
const actions = source.match(/^(?:async )?function (?:beginPointer|clickElement|scrollPage|dispatchMessage|fillForm)\(.+?^\}/gms).join("\n");

function page({ reduced = false, duringAnimation = () => {} } = {}) {
  const events = [];
  const durations = [];
  const routes = [];
  const overlays = [];
  const target = {
    tagName: "BUTTON", innerText: "Next", closest: () => null, getAttribute: () => null,
    getClientRects: () => [{}], getBoundingClientRect: () => ({ width: 50, height: 20, left: 0, top: 0 }),
    contains: () => false, click: () => events.push("click"), scrollIntoView: () => events.push("center"),
  };
  const node = () => ({
    children: [], setAttribute() {}, append(...nodes) { this.children.push(...nodes); }, style: {},
    remove() { this.removed = true; events.push("remove"); },
    attachShadow({ mode }) { this.mode = mode; return this.root = node(); }, getBoundingClientRect: () => ({ width: 100, height: 30 }),
    animate(frames, { duration }) {
      routes.push(frames);
      durations.push(duration);
      events.push("animate");
      return { finished: Promise.resolve().then(() => duringAnimation(target, document, context)) };
    },
  });
  const document = Object.assign(new EventTarget(), {
    documentElement: node(), createElement: node, createElementNS: node,
    querySelectorAll: () => [target], getElementById: () => null, elementFromPoint: () => target,
    scrollingElement: { scrollTop: 0, clientHeight: 800, scrollHeight: 2000 },
  });
  document.documentElement.append = host => overlays.push(host);
  const getWebTab = async () => ({ url: "https://example.org/" });
  const context = vm.createContext({
    document, getWebTab, inFlightTasks: new Map(), requireSiteAccess: async () => {}, getComputedStyle: () => ({}),
    matchMedia: () => ({ matches: reduced }), innerWidth: 1200, innerHeight: 800,
    window: { innerHeight: 800, scrollBy: ({ behavior }) => events.push(behavior) },
    setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: () => 0,
    chrome: {
      tabs: { get: getWebTab },
      scripting: { executeScript: async ({ files, func, args }) => {
        if (files) {
          for (const file of files) vm.runInContext(readFileSync(join(__dirname, "..", file), "utf8"), context);
          return [];
        }
        return [{ result: await func(...args) }];
      } },
    },
  });
  vm.runInContext(actions, context);
  const control = { tabId: 1, label: "Next", kind: "control", href: "", role: "button", scope: "page", context: "", runId: "run" };
  return {
    document, events, durations, routes, overlays, context,
    fill: fields => context.dispatchMessage({
      tabId: 1, type: "DOIT_FILL_FORM", runId: "batch", actionSpeed: "fast", fields,
    }),
    click: (actionSpeed, extra) => context.dispatchMessage({ ...control, type: "DOIT_CLICK_ELEMENT", actionSpeed, ...extra }),
    point: () => context.dispatchMessage({ ...control, type: "DOIT_POINT_ELEMENT" }),
    scroll: direction => context.scrollPage(1, direction),
  };
}

test("Guide me points without clicking and removes the marker on Escape or click", async () => {
  for (const event of [new Event("click"), Object.assign(new Event("keydown"), { key: "Escape" })]) {
    const { document, events, point } = page();
    let marker;
    document.documentElement.append = element => { marker = element; };
    await point();
    document.dispatchEvent(event);
    assert.match(marker.style.cssText, /pointer-events:none/);
    assert.equal(marker.style.width, "50px");
    assert.deepEqual(events, ["remove"]);
  }
});

test("Guide me refuses covered controls without clicking", async () => {
  const { document, events, point } = page();
  document.elementFromPoint = () => ({});
  await assert.rejects(point(), /covers/);
  assert.deepEqual(events, ["center"]);
});

test("click speed is bounded and Stop during animation cancels the click", async () => {
  const { click, durations } = page();
  for (const speed of ["fast", "balanced", "deliberate", "unknown"]) await click(speed);
  assert.deepEqual(durations, [60, 160, 550, 160]);
  const stopped = page({ duringAnimation(_, __, context) { context.doitCanceledClick = "run"; } });
  await assert.rejects(stopped.click(), /Task stopped/);
  assert.deepEqual(stopped.events, ["animate", "remove"]);
});

test("the pointer clicks an already visible target without moving the page", async () => {
  const { click, events } = page();
  await click();
  assert.deepEqual(events, ["animate", "click"]);
});

test("the live check rejects duplicates beyond the snapshot limit", async () => {
  const { document, click, events } = page();
  const target = document.elementFromPoint();
  const others = Array.from({ length: 160 }, () => ({ ...target, innerText: "Other" }));
  document.querySelectorAll = () => [target, ...others, { ...target }];
  await assert.rejects(click(), /Multiple identical controls/);
  assert.ok(!events.includes("click"));
});

test("the live check refuses Send without approval and never presses Delete", async () => {
  for (const [label, approved, clicked] of [["Send", false, false], ["Send", true, true], ["Delete", true, false]]) {
    const { document, click, events } = page();
    document.elementFromPoint().innerText = label;
    const attempt = click("fast", { label, approved });
    if (clicked) await attempt;
    else await assert.rejects(attempt, /changed or disappeared/);
    assert.equal(events.includes("click"), clicked);
  }
});

test("a control inside an open shadow root still needs a direct hit", async () => {
  const { document, click, events } = page();
  const target = document.elementFromPoint();
  const host = { shadowRoot: { querySelectorAll: () => [target], elementFromPoint: () => target } };
  document.elementFromPoint = () => host;
  document.querySelectorAll = selector => selector === "*" ? [host] : [];
  await click();
  assert.ok(events.includes("click"));
});

test("the final click rechecks both identity and coverage after pointer animation", async () => {
  const changed = page({ duringAnimation(target) { target.innerText = "Other"; } });
  await assert.rejects(changed.click(), /target changed/);
  const covered = page({ duringAnimation(_, document) { document.elementFromPoint = () => ({}); } });
  await assert.rejects(covered.click(), /covers/);
  assert.ok(!changed.events.includes("click") && !covered.events.includes("click"));
});

test("smooth scrolling waits for scrollend and skips the top boundary", async () => {
  const { scroll, events, document } = page();
  await scroll("up");
  assert.deepEqual(events, []);
  const pending = scroll("down");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ["smooth"]);
  document.dispatchEvent(new Event("scrollend"));
  await pending;
  assert.deepEqual(events, ["smooth", "remove"]);
});

test("reduced motion skips animations for both click and scroll", async () => {
  const { click, scroll, events } = page({ reduced: true });
  await click();
  await scroll("down");
  assert.deepEqual(events, ["click", "instant"]);
});

function checkboxForm(options) {
  const fixture = page(options);
  const boxes = ["Express", "Print"].map((name, i) => ({
    ...fixture.document.elementFromPoint(), name, tagName: "INPUT", type: "checkbox", checked: false,
    getBoundingClientRect: () => ({ left: i * 120, top: 50, width: 20, height: 20 }),
    click() { this.checked = !this.checked; },
  }));
  fixture.document.querySelectorAll = selector => selector.includes("input") || selector === "*" ? boxes : [];
  const entries = boxes.map(({ name }, fieldIndex) => ({ label: name, value: "true", fieldIndex }));
  return { ...fixture, boxes, entries };
}

test("batch fills continue from the previous field and keep one non-interactive overlay", async () => {
  const { fill, entries, boxes, overlays, routes, durations, context } = checkboxForm();
  const result = await fill(entries);
  assert.ok(result.results.every(item => !item.error));
  assert.ok(boxes.every(box => box.checked));
  assert.deepEqual(durations, [60, 60]);
  assert.equal(routes[0].at(-1).transform, routes[1][0].transform);
  assert.equal(overlays.length, 2);
  for (const [i, host] of overlays.entries()) {
    assert.equal(host.mode, "closed");
    assert.match(host.style.cssText, /pointer-events:none/);
    const [ring, cursor] = host.root.children[1].children;
    assert.equal(ring.style.left, (i * 120 - 3) + "px");
    assert.equal(cursor.children[1].children[0].textContent, (i + 1) + " / 2");
  }
  assert.equal(overlays[0].removed, true);
  assert.ok(!overlays[1].removed);
  context.doitPointer.cancel("batch");
  assert.equal(overlays[1].removed, true);
});

test("a stopped batch or manual input during the glide prevents current and later writes", async () => {
  for (const stop of [true, false]) {
    const { fill, entries, boxes, overlays } = checkboxForm({
      duringAnimation(_, __, context) {
        if (stop) context.doitCanceledClick = "batch";
        else context.doitUserInput = { count: 1 };
      },
    });
    const { results } = await fill(entries);
    assert.equal(results.length, 1);
    assert.match(results[0].error, stop ? /stopped/ : /took over/);
    assert.equal(overlays[0].removed, true);
    assert.ok(boxes.every(box => !box.checked));
  }
});

test("a field disabled during the glide is rechecked before writing", async () => {
  const { fill, entries, boxes } = checkboxForm({ duringAnimation() { boxes[0].disabled = true; } });
  const { results } = await fill([entries[0]]);
  assert.match(results[0].error, /no longer/);
  assert.equal(boxes[0].checked, false);
});

test("reduced motion keeps a static field outline without a cursor", async () => {
  const { fill, entries, boxes, overlays, durations } = checkboxForm({ reduced: true });
  await fill([entries[0]]);
  assert.equal(boxes[0].checked, true);
  assert.deepEqual(durations, []);
  const layer = overlays[0].root.children[1];
  assert.equal(layer.children.length, 1);
  assert.equal(layer.children[0].className, "ring");
});
