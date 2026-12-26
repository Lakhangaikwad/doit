const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const task = {
  type: "DOIT_ASK_MODEL",
  task: "Show the details",
  page: {
    url: "https://example.org/", text: "Page content",
    interactions: [{ index: 0, label: "Details", role: "button", scope: "main", context: "", expanded: "false", pressed: null }],
    fields: [{ index: 0, label: "Name", currentValue: "private-field" }],
    forms: [{ index: 0, action: "https://example.org/submit?private-query" }],
  },
  history: [{ result: "Prior step" }],
  connectionId: "saved",
};
const answer = JSON.stringify({ proposal: { type: "answer", answer: "OK" } });
const openAIReply = {
  status: "completed",
  output: [
    { type: "reasoning" },
    { type: "message", content: [{ type: "output_text", text: answer }] },
  ],
};

function worker(provider, payload, options = {}) {
  const config = { id: "saved", baseUrl: "https://custom.example/v1/", model: "model-id", apiKey: "test-key", ...options.config };
  const settings = options.settings || { doitProvider: provider, doitProviderConfigs: { [provider]: config } };
  const calls = [];
  const event = { addListener() {} };
  const context = vm.createContext({
    URL, AbortSignal, AbortController,
    chrome: {
      action: { onClicked: event }, commands: { onCommand: event },
      runtime: { onInstalled: event, onStartup: event, onMessage: event },
      storage: {
        onChanged: event,
        local: { get: async () => settings },
        session: { get: async () => ({ doitPageConsent: options.consent }) },
      },
      permissions: { contains: async ({ origins }) => {
        if (options.origin) assert.equal(origins[0], options.origin);
        return options.allowed !== false;
      } },
    },
    fetch: async (url, init) => {
      calls.push({ url, ...init, body: JSON.parse(init.body) });
      return Response.json(payload, { status: options.status || 200 });
    },
    importScripts: (...files) => files.forEach(file => {
      vm.runInContext(readFileSync(join(__dirname, "..", file), "utf8"), context, { filename: file });
    }),
  });
  context.importScripts("background.js");
  return { calls, handle: context.handleMessage, validate: context.validateConnection };
}

test("OpenAI uses Responses, the pinned origin, and strict action variants without page field values", async () => {
  const { calls, handle } = worker("openai", openAIReply, { origin: "https://api.openai.com/*" });
  const { proposal } = await handle(task);
  assert.equal(proposal.answer, "OK");
  const [{ url, headers, body, redirect, credentials }] = calls;
  assert.equal(url, "https://api.openai.com/v1/responses");
  assert.equal(headers.Authorization, "Bearer test-key");
  assert.equal(headers["x-api-key"], undefined);
  assert.equal(redirect, "error");
  assert.equal(credentials, "omit");
  assert.equal(body.store, false);
  assert.equal(body.temperature, undefined);
  assert.equal(body.model, "model-id");
  assert.ok(body.text.format.strict);
  const variants = body.text.format.schema.properties.proposal.anyOf;
  assert.deepEqual(variants.map(item => item.properties.type.enum[0]), ["answer", "click_element", "scroll", "fill_form", "fill_field"]);
  for (const variant of variants) assert.deepEqual(variant.required, Object.keys(variant.properties));
  assert.doesNotMatch(JSON.stringify(body), /private-field|private-query|test-key/);
  assert.deepEqual(JSON.parse(body.input).currentPage.interactions[0],
    { label: "Details", role: "button", scope: "main", expanded: "false" });
});

test("Claude uses Messages, separates the system prompt and extracts only text blocks", async () => {
  const text = JSON.stringify({ proposal: { type: "scroll", direction: "down", reason: "Look below." } });
  const { calls, handle } = worker("anthropic", {
    stop_reason: "end_turn", content: [{ type: "thinking", thinking: "ignored" }, { type: "text", text }],
  }, { config: { model: "claude-haiku-5-5" }, origin: "https://api.anthropic.com/*" });
  assert.equal((await handle(task)).proposal.direction, "down");
  const [{ url, headers, body }] = calls;
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  assert.equal(headers["x-api-key"], "test-key");
  assert.equal(headers.Authorization, undefined);
  assert.ok(headers["anthropic-version"]);
  assert.equal(headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.ok(body.max_tokens > 0 && body.system);
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].role, "user");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.equal(body.output_config.effort, "low");
  assert.doesNotMatch(JSON.stringify(body), /private-field|private-query|test-key/);
});

test("the saved model test never sends task history or page data and checks the reply", async () => {
  const message = { ...task, type: "DOIT_TEST_MODEL" };
  const { handle, calls } = worker("openai", openAIReply, { consent: false });
  assert.equal((await handle(message)).ok, true);
  assert.doesNotMatch(JSON.stringify(calls[0].body), /Page content|example.org|Prior step|Show the details/);
  const bad = worker("anthropic", { content: [{ type: "text", text: '{"type":"answer","answer":"Error"}' }] });
  await assert.rejects(bad.handle(message), /expected answer/);
});

test("permission, consent and a changed model each prevent a request", async () => {
  for (const options of [{ allowed: false }, { consent: false }, { config: { id: "other" } }, { config: { apiKey: "" } }]) {
    const { handle, calls } = worker("openai", openAIReply, options);
    await assert.rejects(handle(task), /access|connection changed|API key/);
    assert.equal(calls.length, 0);
  }
});

test("refusals, truncation and authentication errors are never treated as actions", async () => {
  for (const [provider, payload, status, expected] of [
    ["openai", { ...openAIReply, status: "incomplete" }, 200, /finish/],
    ["openai", { output: [{ type: "message", content: [{ type: "refusal" }] }] }, 200, /declined/],
    ["anthropic", { stop_reason: "max_tokens", content: [{ type: "text", text: answer }] }, 200, /finish/],
    ["anthropic", { stop_reason: "refusal" }, 200, /declined/],
    ["openai", { error: { message: "bad key test-key" } }, 401, /API key/],
  ]) {
    const { handle } = worker(provider, payload, { status });
    await assert.rejects(handle(task), error => expected.test(error.message) && !error.message.includes("test-key"));
  }
});

test("existing compatible endpoints and legacy Ollama settings keep their original protocols", async () => {
  const compatible = worker("openai-compatible", { choices: [{ message: { content: answer } }] });
  assert.equal((await compatible.handle(task)).proposal.answer, "OK");
  assert.equal(compatible.calls[0].url, "https://custom.example/v1/chat/completions");
  assert.equal(compatible.calls[0].headers.Authorization, "Bearer test-key");
  const ollama = worker("ollama", { message: { content: answer } }, {
    settings: { doitProvider: "ollama", doitBaseUrl: "http://localhost:11434", doitModel: "local" },
  });
  assert.equal((await ollama.handle({ ...task, connectionId: undefined })).proposal.answer, "OK");
  assert.equal(ollama.calls[0].url, "http://localhost:11434/api/chat");
  assert.equal(ollama.calls[0].headers.Authorization, undefined);
  assert.equal(ollama.calls[0].body.stream, false);
});

test("custom endpoint validation prohibits broad permissions and nonlocal HTTP", () => {
  const { validate } = worker("ollama", {});
  for (const baseUrl of ["https://*/v1", "http://remote.example", "https://a:b@remote.example"]) {
    assert.throws(() => validate("openai-compatible", { baseUrl, model: "m", apiKey: "k" }));
  }
  assert.throws(() => validate("ollama", { baseUrl: "https://remote.example", model: "m" }), /localhost/);
});

test("request grammar covers every supported action when applicable and only highlights in Guide me", async () => {
  const { calls, handle } = worker("openai", openAIReply);
  const msg = { ...task, task: "Fill and submit the form", page: { ...task.page,
    fields: [...task.page.fields, { index: 1, searchable: true, label: "Search" }],
    forms: [{ index: 0, submittable: true, action: "https://example.org/save?private-query" }],
  } };
  await handle(msg);
  await handle({ ...msg, guideMode: true });
  const variants = calls.map(call => call.body.text.format.schema.properties.proposal.anyOf);
  assert.equal(variants[0].length, 7);
  assert.deepEqual(variants[1].map(item => item.properties.type.enum[0]), ["answer", "click_element"]);
  assert.doesNotMatch(JSON.stringify(calls), /private-query|private-field/);
});

test("Ollama prompt is bounded, keeps relevant late items, original field IDs and reported counts", async () => {
  const { calls, handle } = worker("ollama", {
    message: { content: answer }, prompt_eval_count: 998, eval_count: 33,
  }, { config: { baseUrl: "http://localhost:11434" } });
  const range = length => Array.from({ length }, (_, i) => i);
  const page = { ...task.page, url: "https://example.org/form?secret-query",
    text: "Page header\n" + "Irrelevant dashboard content\n".repeat(500) + "Consignor Fortunate Logistics",
    interactions: range(160).map(i => ({ label: i === 159 ? "Change Consignor" : "Item " + i, role: "button", scope: "main" })),
    fields: range(80).map(index => ({ index, label: index === 79 ? "Consignor" : "Contact " + index, type: "select",
      currentValue: "secret-value", options: range(60).map(j => ({ label: index === 79 && j === 59 ? "Fortunate" : "Company " + j, value: "hidden-id" })) })),
  };
  const { usage } = await handle({ ...task, task: "Change Consignor to Fortunate", page });
  const { body } = calls[0];
  assert.deepEqual(structuredClone(usage), { input: 998, output: 33 });
  assert.equal(body.think, false);
  assert.equal(body.options.temperature, 0);
  assert.ok(body.options.num_predict <= 1024);
  assert.ok(body.options.num_ctx >= 4096);
  assert.ok(body.keep_alive);
  assert.ok(body.messages[1].content.length < 8000);
  const { currentPage } = JSON.parse(body.messages[1].content);
  assert.equal(currentPage.partialFields, true);
  assert.equal(currentPage.partialControls, true);
  assert.match(currentPage.visibleText, /Fortunate/);
  assert.ok(currentPage.interactions.some(item => item.label === "Change Consignor"));
  assert.ok(currentPage.fields.find(item => item.index === 79).options.includes("Fortunate"));
  assert.doesNotMatch(JSON.stringify(body), /secret-query|secret-value|hidden-id/);
});

test("page summaries exclude irrelevant controls, forms and chat history and accept answers only", async () => {
  const { calls, handle } = worker("openai", { ...openAIReply, usage: { input_tokens: 98, output_tokens: 23 } });
  const { usage } = await handle({ ...task, task: "Summarize this page", earlier: [{ request: "Before", outcome: "Irrelevant" }] });
  const { body } = calls[0];
  assert.deepEqual(structuredClone(usage), { input: 98, output: 23 });
  assert.ok(body.input.includes("Page content"));
  assert.doesNotMatch(body.input, /interactions|forms|fields|Irrelevant/);
  assert.deepEqual(body.text.format.schema.properties.proposal.properties.type.enum, ["answer"]);
  const local = worker("ollama", { message: { content: '{"type":"scroll","direction":"down"}' } },
    { config: { baseUrl: "http://localhost:11434" } });
  await assert.rejects(local.handle({ ...task, task: "Summarize this page" }), /unavailable action/);
});

test("Ollama cannot use a guessed field index omitted by the prompt budget", async () => {
  const { calls, handle } = worker("ollama", {
    message: { content: JSON.stringify({ type: "fill_field", fieldIndex: 79, value: "test" }) },
  }, { config: { baseUrl: "http://localhost:11434" } });
  const fields = Array.from({ length: 80 }, (_, index) => ({ index, label: "Field " + index, type: "text" }));
  await assert.rejects(handle({ ...task, page: { ...task.page, fields } }), /unlisted target/);
  assert.ok(!JSON.parse(calls[0].body.messages[1].content).currentPage.fields.some(field => field.index === 79));
});

test("Ollama truncation is rejected and unreported counts remain unknown", async () => {
  const settings = { config: { baseUrl: "http://localhost:11434" } };
  const truncated = worker("ollama", { message: { content: answer }, done_reason: "length" }, settings);
  await assert.rejects(truncated.handle(task), /reply limit/);
  const noCounts = worker("ollama", { message: { content: answer } }, settings);
  assert.equal((await noCounts.handle(task)).usage, undefined);
});
