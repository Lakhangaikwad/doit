const form = document.getElementById("settingsForm");
const provider = document.getElementById("provider");
const baseUrl = document.getElementById("baseUrl");
const model = document.getElementById("model");
const apiKey = document.getElementById("apiKey");
const apiKeyField = document.getElementById("apiKeyField");
const providerHint = document.getElementById("providerHint");
const settingsStatus = document.getElementById("settingsStatus");
const clearSettingsButton = document.getElementById("clearSettingsButton");
const displaySettingsForm = document.getElementById("displaySettingsForm");
const displayMode = document.getElementById("displayMode");
const popupWidth = document.getElementById("popupWidth");
const popupWidthValue = document.getElementById("popupWidthValue");
const displayStatus = document.getElementById("displayStatus");

function emptyProviderConfigs() {
  return {
    ollama: { baseUrl: "http://localhost:11434", model: "", apiKey: "" },
    "openai-compatible": { baseUrl: "https://api.openai.com/v1", model: "", apiKey: "" },
  };
}

function normalizeProviderConfigs(value) {
  const configs = emptyProviderConfigs();
  if (!value || typeof value !== "object" || Array.isArray(value)) return configs;
  for (const name of Object.keys(configs)) {
    const saved = value[name];
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) continue;
    for (const key of ["baseUrl", "model", "apiKey"]) {
      if (typeof saved[key] === "string") configs[name][key] = saved[key];
    }
  }
  return configs;
}

let savedProviderConfigs = emptyProviderConfigs();
let providerDrafts = emptyProviderConfigs();
let activeProvider = provider.value;

function updateProviderFields() {
  const isOllama = provider.value === "ollama";
  const defaultBaseUrl = isOllama ? "http://localhost:11434" : "https://api.openai.com/v1";
  baseUrl.value = baseUrl.value || defaultBaseUrl;
  apiKeyField.hidden = isOllama;
  apiKey.required = !isOllama;
  providerHint.textContent = isOllama
    ? "Start Ollama locally, pull a model, and enter its exact installed name. Values are kept separately per provider; save to keep them between sessions."
    : "Use an OpenAI-compatible chat-completions endpoint. Values are kept separately per provider; save to keep them between sessions.";
}

function captureProviderDraft(name) {
  providerDrafts[name] = {
    baseUrl: baseUrl.value,
    model: model.value,
    apiKey: apiKey.value,
  };
}

function showProviderConfig(name) {
  activeProvider = name;
  const config = providerDrafts[name] || emptyProviderConfigs()[name];
  baseUrl.value = config.baseUrl;
  model.value = config.model;
  apiKey.value = config.apiKey;
  updateProviderFields();
}

function validateEndpoint(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Enter a valid endpoint URL.");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Endpoint must use HTTP or HTTPS.");
  if (provider.value === "ollama" && !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) {
    throw new Error("For this version, Ollama must use localhost or 127.0.0.1.");
  }
  if (provider.value !== "ollama" && parsed.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) {
    throw new Error("Remote model endpoints must use HTTPS.");
  }
  return parsed;
}

function updatePopupWidthValue() {
  popupWidthValue.textContent = `${popupWidth.value} px`;
}

provider.addEventListener("change", () => {
  captureProviderDraft(activeProvider);
  showProviderConfig(provider.value);
});
baseUrl.addEventListener("input", () => captureProviderDraft(activeProvider));
model.addEventListener("input", () => captureProviderDraft(activeProvider));
apiKey.addEventListener("input", () => captureProviderDraft(activeProvider));
baseUrl.addEventListener("focus", () => { baseUrl.dataset.edited = "true"; });
popupWidth.addEventListener("input", updatePopupWidthValue);

chrome.storage.local.get([
  "doitProvider", "doitBaseUrl", "doitModel", "doitApiKey", "doitProviderConfigs", "doitDisplayMode", "doitPopupWidth",
]).then(settings => {
  savedProviderConfigs = normalizeProviderConfigs(settings.doitProviderConfigs);
  const savedProvider = ["ollama", "openai-compatible"].includes(settings.doitProvider)
    ? settings.doitProvider
    : "ollama";
  if (!settings.doitProviderConfigs || !settings.doitProviderConfigs[savedProvider]) {
    savedProviderConfigs[savedProvider] = {
      baseUrl: settings.doitBaseUrl || savedProviderConfigs[savedProvider].baseUrl,
      model: settings.doitModel || "",
      apiKey: settings.doitApiKey || "",
    };
  }
  providerDrafts = normalizeProviderConfigs(savedProviderConfigs);
  provider.value = savedProvider;
  showProviderConfig(savedProvider);
  if (settings.doitDisplayMode) displayMode.value = settings.doitDisplayMode;
  if (settings.doitPopupWidth) popupWidth.value = settings.doitPopupWidth;
  updatePopupWidthValue();
}).catch(error => {
  settingsStatus.textContent = error.message || "Could not load saved settings.";
  displayStatus.textContent = "Could not load display settings.";
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  settingsStatus.textContent = "";
  try {
    const endpoint = validateEndpoint(baseUrl.value.trim());
    if (!model.value.trim()) throw new Error("Enter a model name.");
    if (provider.value !== "ollama" && !apiKey.value.trim()) throw new Error("Enter your API key.");

    const origin = `${endpoint.origin}/*`;
    const granted = await chrome.permissions.request({ origins: [origin] });
    if (!granted) throw new Error("Endpoint access was not granted; settings were not saved.");

    const config = {
      baseUrl: endpoint.href.replace(/\/+$/, ""),
      model: model.value.trim(),
      apiKey: provider.value === "ollama" ? "" : apiKey.value.trim(),
    };
    providerDrafts[provider.value] = config;
    savedProviderConfigs[provider.value] = { ...config };
    await chrome.storage.local.set({
      doitProvider: provider.value,
      doitBaseUrl: config.baseUrl,
      doitModel: config.model,
      doitApiKey: config.apiKey,
      doitProviderConfigs: savedProviderConfigs,
    });
    settingsStatus.textContent = "Model settings saved.";
  } catch (error) {
    settingsStatus.textContent = error.message || "Could not save settings.";
  }
});

displaySettingsForm.addEventListener("submit", async event => {
  event.preventDefault();
  displayStatus.textContent = "";
  try {
    if (!["popup", "sidepanel"].includes(displayMode.value)) throw new Error("Choose popup or side panel.");
    await chrome.storage.local.set({
      doitDisplayMode: displayMode.value,
      doitPopupWidth: Math.min(720, Math.max(320, Number(popupWidth.value))),
    });
    displayStatus.textContent = "Display settings saved. The new mode applies the next time you open doit.";
  } catch (error) {
    displayStatus.textContent = error.message || "Could not save display settings.";
  }
});

clearSettingsButton.addEventListener("click", async () => {
  try {
    const settings = await chrome.storage.local.get(["doitBaseUrl", "doitProviderConfigs"]);
    const origins = [];
    const endpoints = [
      settings.doitBaseUrl,
      ...Object.values(settings.doitProviderConfigs || {}).map(config => config?.baseUrl),
    ];
    for (const endpoint of endpoints) {
      if (!endpoint) continue;
      try {
        const origin = `${new URL(endpoint).origin}/*`;
        if (!origins.includes(origin)) origins.push(origin);
      } catch {
        continue;
      }
    }
    await chrome.storage.local.remove(["doitProvider", "doitBaseUrl", "doitModel", "doitApiKey", "doitProviderConfigs"]);
    if (origins.length) await chrome.permissions.remove({ origins });
    form.reset();
    savedProviderConfigs = emptyProviderConfigs();
    providerDrafts = emptyProviderConfigs();
    showProviderConfig(provider.value);
    settingsStatus.textContent = "Saved model settings and endpoint permission deleted.";
  } catch (error) {
    settingsStatus.textContent = error.message || "Could not delete saved model settings.";
  }
});

updateProviderFields();
