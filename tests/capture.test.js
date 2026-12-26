const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(join(__dirname, "../background.js"), "utf8");
const capture = source.slice(source.indexOf("async function loadPageTools("), source.indexOf("async function fillField("));
const tools = readFileSync(join(__dirname, "../page-tools.js"), "utf8");
const location = new URL("https://example.org/start");

function element(tagName, innerText, props = {}) {
  return {
    tagName, innerText, closest: () => null, getClientRects: () => [{}],
    getAttribute: () => null, hasAttribute: () => false, ...props,
  };
}

function root(...nodes) {
  return {
    scans: 0,
    getElementById: () => null,
    querySelectorAll(selector) {
      if (selector === "*") {
        this.scans++;
        return nodes;
      }
      if (selector === "form") return nodes.filter(node => node.tagName === "FORM");
      if (selector === "input, textarea, select") return nodes.filter(node => ["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName));
      if (selector === "a[href]") return nodes.filter(node => node.tagName === "A");
      if (selector.startsWith("a[href],")) return nodes.filter(node => ["A", "BUTTON"].includes(node.tagName));
      if (selector.startsWith("[contenteditable")) return [];
      if (selector === "audio, video") return nodes.filter(node => ["AUDIO", "VIDEO"].includes(node.tagName));
      throw new Error(`Unexpected selector ${selector}`);
    },
  };
}

async function snapshot(document) {
  let styleReads = 0;
  const context = vm.createContext({
    document: Object.assign(document, { documentElement: { scrollHeight: 500 } }),
    window: { innerHeight: 500, scrollY: 0 }, location, URL,
    MAX_PAGE_TEXT: 18000,
    getComputedStyle: element => {
      styleReads++;
      return { display: element.hidden ? "none" : "block" };
    },
    getWebTab: async () => ({ url: location.href }),
    requireSiteAccess: async () => {},
    chrome: { scripting: { executeScript: async ({ func, args, files }) => {
      if (files) return vm.runInContext(tools, context);
      return [{ result: func(...args) }];
    } } },
  });
  const { page } = await vm.runInContext(`${capture}\ncapturePage(1)`, context);
  return { page: structuredClone(page), styleReads };
}

test("snapshot discovers each open root once and retains breadth-first order and safety checks", async () => {
  const nested = root(element("BUTTON", "Nested"), element("VIDEO", "", { paused: false, ended: false }));
  const first = root(element("BUTTON", "First"), { shadowRoot: nested });
  const second = root(element("BUTTON", "Second"), element("BUTTON", "Delete"));
  const document = root(
    element("A", "Home", { href: location.href }), { shadowRoot: first }, { shadowRoot: second },
    element("A", "External", { href: "https://other.example/" }), element("BUTTON", "Hidden", { hidden: true }),
  );
  const { page } = await snapshot(document);
  assert.deepEqual(page.interactions.map(item => item.label), ["Home", "First", "Second", "Nested"]);
  assert.deepEqual(page.links.map(link => link.text), ["Home", "External"]);
  assert.equal(page.media[0].playing, true);
  assert.deepEqual([document, first, second, nested].map(root => root.scans), [1, 1, 1, 1]);
});

test("snapshot stops layout reads at the eligible link and interaction limits", async () => {
  const links = Array.from({ length: 1000 }, (_, i) => element("A", `Item ${i}`, { href: location.href }));
  const { page, styleReads } = await snapshot(root(...links));
  assert.equal(page.links.length, 80);
  assert.equal(page.links.at(-1).text, "Item 79");
  assert.equal(page.interactions.length, 160);
  assert.equal(page.interactions.at(-1).label, "Item 159");
  assert.ok(styleReads <= 240, `read styles ${styleReads} times`);
});

test("eligible form and field indices stay aligned after exclusions and limits", async () => {
  const forms = Array.from({ length: 31 }, () => element("FORM", "", {
    action: location.href, querySelector: () => null, querySelectorAll: () => [],
  }));
  const excluded = element("FORM", "Payment", { querySelector: () => null, querySelectorAll: () => [] });
  const field = (name, form) => element("INPUT", "", { name, form, type: "text", value: "" });
  const { page } = await snapshot(root(
    excluded, ...forms, field("Email", excluded), field("Secret", null), field("Email", forms[30]),
    field("q", forms[29]), ...Array.from({ length: 100 }, (_, i) => field(`Field ${i}`, null)),
  ));
  assert.equal(page.forms.length, 30);
  assert.deepEqual(page.forms[29].fields, [0]);
  assert.equal(page.forms[29].searchable, true);
  assert.equal(page.fields[0].label, "q");
  assert.equal(page.fields[0].autoFill, true);
  assert.equal(page.fields.length, 80);
  assert.equal(page.fields[79].label, "Field 78");
});

test("a search form stays usable beside suggestions and a hidden upload, but other forms stay excluded", async () => {
  const form = (text, method, ...inputs) => {
    const node = element("FORM", text, {
      action: location.href, method, querySelectorAll: () => inputs,
      querySelector: selector => inputs.find(item => selector.includes(`"${item.type}"`)) || null,
    });
    inputs.forEach(item => { item.form = node; });
    return node;
  };
  const input = (name, type = "text", props = {}) => element("INPUT", "", { name, type, value: "", ...props });
  const upload = () => input("image", "file", { hidden: true });
  const cases = [
    [form("my account Remove", "get", input("search_query"), upload()), true],
    [form("Remove", "post", input("search_query")), false],
    [form("Remove", "get", input("search_query"), input("Email")), false],
    [form("Remove", "get", input("Email")), false],
    [form("", "get", input("search_query"), input("pw", "password")), false],
  ];
  for (const [node, allowed] of cases) {
    const { page } = await snapshot(root(node, ...node.querySelectorAll()));
    assert.equal(page.forms.length, allowed ? 1 : 0);
    assert.equal(page.fields.some(field => field.searchable), allowed);
  }
});

test("a freight form exposes its lookup fields even with Payment type and identical search hints", async () => {
  const form = element("FORM", "New Bilty\nPayment type\nConsignor\nConsignee\nSave Bilty", {
    action: location.href, method: "post", querySelector: () => null, querySelectorAll: () => inputs,
  });
  const inputs = ["Consignor", "Consignee"].map(label => element("INPUT", "", {
    type: "search", form, readOnly: true, placeholder: "Search name / code / GSTIN / mobile",
    labels: [{ innerText: label }], getAttribute: name => name === "role" ? "combobox" : null,
  }));
  const { page } = await snapshot(root(form, ...inputs));
  assert.equal(page.forms.length, 0);
  assert.deepEqual(page.fields.map(field => [field.label, field.type, field.searchable, field.filled]), [
    ["Consignor", "combobox", false, false],
    ["Consignee", "combobox", false, false],
  ]);
  form.innerText = "Payment type\nCheckout";
  assert.equal((await snapshot(root(form, ...inputs))).page.fields.length, 0);
  form.innerText = "Payment type";
  inputs.push(element("INPUT", "", { type: "text", name: "credit card", form }));
  assert.equal((await snapshot(root(form, ...inputs))).page.fields.length, 0);
});
