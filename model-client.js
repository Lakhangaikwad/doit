// Restrict the output grammar to actions available on this page. Do not
// duplicate long property descriptions already covered by the instructions.
function actionSchema(types, wrapped) {
  const string = { type: "string" };
  const integer = { type: "integer" };
  const entry = {
    type: "object", properties: { fieldIndex: integer, value: string },
    required: ["fieldIndex", "value"], additionalProperties: false,
  };
  const actions = {
    answer: { answer: string, outcome: { type: "string", enum: ["done", "needs_info", "blocked"] } },
    click_element: { targetName: string, targetRole: string, targetScope: string, targetContext: string, reason: string },
    scroll: { direction: { type: "string", enum: ["up", "down"] }, reason: string },
    search: { fieldIndex: integer, value: string, reason: string },
    fill_field: { fieldIndex: integer, value: string, reason: string },
    fill_form: { fields: { type: "array", items: entry }, reason: string },
    submit_form: { formIndex: integer, reason: string },
  };
  const variants = types.map(type => {
    const properties = { type: { type: "string", enum: [type] }, ...actions[type] };
    return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
  });
  const proposal = variants.length === 1 ? variants[0] : { anyOf: variants };
  return wrapped ? { type: "object", properties: { proposal }, required: ["proposal"], additionalProperties: false } : proposal;
}

async function getModelConnection(connectionId) {
  const settings = await chrome.storage.local.get(MODEL_SETTING_KEYS);
  const name = settings.doitProvider;
  const saved = savedConnections(settings)[name];
  if (saved?.id !== connectionId) throw new Error("The model connection changed. Send again to use the new settings.");
  const config = validateConnection(name, saved);
  const allowed = await chrome.permissions.contains({ origins: [originPattern(config.baseUrl)] });
  if (!allowed) throw new Error("Model access is missing. Save the connection again to allow access.");
  return { name, ...config };
}

async function testModel({ connectionId }) {
  const connection = await getModelConnection(connectionId);
  const { proposal, usage } = await requestProposal(connection, {
    system: 'Return {"type":"answer","answer":"OK","outcome":"done"} only.',
    input: "Reply OK.", actions: ["answer"], test: true,
  });
  if (proposal.type !== "answer" || !/^OK[.!]?$/i.test(proposal.answer.trim())) {
    throw new Error("Connected, but the model did not return the expected answer.");
  }
  return { ok: true, usage };
}

function buildModelRequest({ name, model, baseUrl, apiKey }, { system, input, actions, reading, filling, test }) {
  const headers = { "Content-Type": "application/json" };
  const user = { role: "user", content: input };
  if (name === "openai" || name === "anthropic") {
    const instructions = system + ' Put the action in "proposal".' + (actions.includes("click_element") ? " Use an empty targetContext if absent." : "");
    const limit = test ? 512 : reading || filling ? 4096 : 1536;
    const format = { type: "json_schema", schema: actionSchema(actions, true) };
    if (name === "openai") {
      headers.Authorization = `Bearer ${apiKey}`;
      return {
        url: `${baseUrl}/responses`,
        headers,
        body: {
          model, instructions, input, store: false, max_output_tokens: limit,
          text: { format: { ...format, name: "browser_step", strict: true } },
        },
      };
    }
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2026-10-21";
    headers["anthropic-dangerous-direct-browser-access"] = "true";
    const output_config = { format };
    if (model === "claude-haiku-5-5") output_config.effort = "low";
    return {
      url: `${baseUrl}/messages`,
      headers,
      body: { model, system: instructions, messages: [user], max_tokens: limit, output_config },
    };
  }

  const messages = [{ role: "system", content: system }, user];
  if (name === "ollama") {
    // A compact input and a stable context size help on small local models.
    // Reserve more room for summaries, multi-field edits and non-Latin text.
    const num_predict = test ? 96 : reading ? 1536 : filling || actions.includes("fill_form") ? 1024 : 384;
    const estimate = Math.ceil((system.length + input.length) / 3) + (input.match(/[^\x00-\x7f]/g)?.length || 0);
    const num_ctx = estimate + num_predict + 256 <= 4096 ? 4096 : 8192;
    return {
      url: `${baseUrl}/api/chat`, headers,
      body: {
        model, messages, stream: false, format: actionSchema(actions, false),
        think: false, keep_alive: "10m", options: { temperature: 0, num_ctx, num_predict },
      },
    };
  }
  headers.Authorization = `Bearer ${apiKey}`;
  return { url: `${baseUrl}/chat/completions`, headers, body: { model, messages, temperature: 0.2 } };
}

function modelResponseText(name, payload) {
  if (name === "openai") {
    if (payload.status && payload.status !== "completed") throw new Error("OpenAI did not finish the response. Try a shorter task.");
    const blocks = payload.output?.filter(item => item.type === "message").flatMap(item => item.content || []) || [];
    if (blocks.some(block => block.type === "refusal")) throw new Error("OpenAI declined this request.");
    return blocks.filter(block => block.type === "output_text").map(block => block.text).join("");
  }
  if (name === "anthropic") {
    if (payload.stop_reason === "refusal") throw new Error("Claude declined this request.");
    if (payload.stop_reason && !["end_turn", "stop_sequence"].includes(payload.stop_reason)) {
      throw new Error("Claude did not finish the response. Try a shorter task.");
    }
    return payload.content?.filter(block => block.type === "text").map(block => block.text).join("");
  }
  if (name === "ollama") {
    if (payload.done_reason === "length") throw new Error("Ollama reached the reply limit. Try a shorter request.");
    return payload.message?.content;
  }
  return payload.choices?.[0]?.message?.content;
}

function modelRequestError(name, status) {
  // Raw provider errors can echo keys or request data into conversation logs.
  const prefix = `${MODEL_PROVIDERS[name].name} (${status})`;
  if (name === "ollama" && status === 403) {
    return new Error(`Ollama returned 403. Allow chrome-extension://${chrome.runtime.id} in OLLAMA_ORIGINS and restart Ollama.`);
  }
  const help = {
    400: "Check the model ID and its support for structured JSON responses.",
    401: "Check your API key in Settings.",
    402: "Check your API billing and credit balance.",
    403: "Check your API key permissions and model access.",
    404: "Check the model ID and endpoint in Settings.",
    413: "Try a smaller page or a shorter task.",
    429: "Check your rate limit and API credits, then try again later.",
  };
  return new Error(`${prefix} ${help[status] || "Model request failed. Try again later."}`);
}

async function requestProposal(connection, prompt, signal) {
  const { name } = connection;
  const { url, headers, body } = buildModelRequest(connection, prompt);
  let payload;
  try {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(180000);
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      credentials: "omit",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw modelRequestError(name, response.status);
    payload = await response.json();
    signal?.throwIfAborted();
  } catch (error) {
    if (signal?.aborted) throw new Error("Task stopped.");
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      throw new Error("The model took too long to respond. Try a faster model or a shorter task.");
    }
    if (error.name === "TypeError") throw new Error(`Could not reach ${MODEL_PROVIDERS[name].name}. Check the connection and endpoint.`);
    if (error.name === "SyntaxError") throw new Error("The model endpoint did not return JSON. Check the endpoint in Settings.");
    throw error;
  }
  const content = payload && modelResponseText(name, payload);
  if (typeof content !== "string" || !content.trim()) throw new Error("The model returned an empty response.");
  const proposal = parseProposal(content);
  // Some compatible models call a dropdown lookup a search. Route that
  // through the normal field path so it can never submit the outer form.
  if (proposal.type === "search" && prompt.currentPage?.fields?.some(field =>
    field.index === proposal.fieldIndex && field.type === "combobox")) {
    proposal.type = "fill_field";
  }
  if (!prompt.actions.includes(proposal.type)) throw new Error("The model suggested an unavailable action. No action was taken.");
  // A small model can guess a field number that exists only in the larger
  // local snapshot. Do not expand its choices beyond what it actually saw.
  const fields = proposal.type === "fill_form" ? proposal.fields
    : ["fill_field", "search"].includes(proposal.type) ? [proposal] : [];
  if (fields.some(entry => !prompt.currentPage?.fields?.some(field => field.index === entry.fieldIndex))
    || (proposal.type === "submit_form" && !prompt.currentPage?.forms?.some(form => form.index === proposal.formIndex))
    || (proposal.type === "click_element" && !proposal.targetName)) {
    throw new Error("The model chose an unlisted target. Try naming the field or control directly.");
  }
  const reported = payload.usage;
  const input = name === "ollama" ? payload.prompt_eval_count : reported?.input_tokens ?? reported?.prompt_tokens;
  const output = name === "ollama" ? payload.eval_count : reported?.output_tokens ?? reported?.completion_tokens;
  const usage = Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0
    ? { input, output } : undefined;
  return { proposal, usage };
}
