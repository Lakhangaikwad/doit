const form = document.getElementById("settingsForm");
const provider = document.getElementById("provider");
const baseUrl = document.getElementById("baseUrl");
const model = document.getElementById("model");
const apiKey = document.getElementById("apiKey");
const apiKeyField = document.getElementById("apiKeyField");
const apiKeyLink = document.getElementById("apiKeyLink");
const providerHint = document.getElementById("providerHint");
const findModels = document.getElementById("findModels");
const installedModels = document.getElementById("installedModels");
const settingsStatus = document.getElementById("settingsStatus");
const clearSettingsButton = document.getElementById("clearSettingsButton");
const displaySettingsForm = document.getElementById("displaySettingsForm");
const displayMode = document.getElementById("displayMode");
const speedSelect = document.getElementById("actionSpeed");
const voiceSelect = document.getElementById("voiceMode");
const speechLanguage = document.getElementById("speechLanguage");
const localSpeech = document.getElementById("localSpeech");
const speechHint = document.getElementById("speechHint");
const installSpeech = document.getElementById("installSpeech");
const popupWidth = document.getElementById("popupWidth");
const popupWidthValue = document.getElementById("popupWidthValue");
const displayStatus = document.getElementById("displayStatus");

function restoreSpeechLanguage(saved) {
  const preferred = saved || speechLocale();
  speechLanguage.value = [...speechLanguage.options].some(option => option.value === preferred) ? preferred : "browser";
}

async function checkSpeechPack() {
  installSpeech.hidden = true;
  if (!localSpeech.checked) {
    speechHint.textContent = "Choose the language you speak most. Browser speech recognition may process audio online. No speech API key is needed.";
    return true;
  }
  const api = window.SpeechRecognition || window.webkitSpeechRecognition;
  const lang = speechLocale(speechLanguage.value);
  speechHint.textContent = "Checking on-device support…";
  const state = await speechPackState(api, lang);
  if (!localSpeech.checked || speechLocale(speechLanguage.value) !== lang) return false;
  if (state === "available") {
    speechHint.textContent = `On-device speech is ready for ${lang}. Your selected chat model can still receive the transcript.`;
    return true;
  }
  if (state === "downloadable" && api.install) {
    speechHint.textContent = `Download the ${lang} language pack, then save settings.`;
    installSpeech.hidden = false;
  } else if (state === "downloading") {
    speechHint.textContent = "The language pack is downloading. Save settings when it finishes.";
  } else {
    speechHint.textContent = `This browser has no on-device speech pack for ${lang}. Try another language or uncheck on-device mode to use browser speech.`;
  }
  return false;
}

for (const field of [localSpeech, speechLanguage]) {
  field.addEventListener("change", () => {
    displayStatus.textContent = "";
    checkSpeechPack();
  });
}
installSpeech.addEventListener("click", async () => {
  const api = window.SpeechRecognition || window.webkitSpeechRecognition;
  installSpeech.disabled = true;
  speechHint.textContent = "Installing language pack…";
  try {
    const installed = await api.install({ langs: [speechLocale(speechLanguage.value)], processLocally: true });
    if (!installed) throw new Error();
    await checkSpeechPack();
  } catch {
    speechHint.textContent = "The pack was not installed. Check the browser download prompt and try again.";
  } finally {
    installSpeech.disabled = false;
  }
});

const endpointField = document.getElementById("endpointField");
const presetField = document.getElementById("presetField");
const modelPreset = document.getElementById("modelPreset");
const modelField = document.getElementById("modelField");
const testConnection = document.getElementById("testConnection");
const testHint = document.getElementById("testHint");
const modelShortcut = document.getElementById("modelShortcut");
const modelSwitcher = document.getElementById("modelSwitcher");
let drafts = {};
let activeProvider = provider.value;
let savedProvider;
let savedConfig;
let writingSettings = false;

function updatePopupWidthValue() {
  popupWidthValue.textContent = `${popupWidth.value} px`;
}

function readDraft() {
  return {
    baseUrl: baseUrl.value.trim(),
    model: modelPreset.value || model.value.trim(),
    apiKey: apiKey.value.trim(),
  };
}

function showStatus(text = "", error = false) {
  settingsStatus.classList.toggle("is-error", error);
  settingsStatus.textContent = text;
}

function updateTestButton() {
  const draft = readDraft();
  const ready = savedProvider === activeProvider && savedConfig
    && draft.baseUrl === savedConfig.baseUrl && draft.model === savedConfig.model && draft.apiKey === savedConfig.apiKey;
  testConnection.disabled = !ready;
  testHint.textContent = ready
    ? "Testing sends a short prompt without page data. API charges may apply."
    : "Save first to test this connection.";
}

function setBusy(busy) {
  for (const field of form.elements) field.disabled = busy;
  clearSettingsButton.disabled = busy;
  if (!busy) {
    baseUrl.disabled = endpointField.hidden;
    model.disabled = modelField.hidden;
    apiKey.disabled = apiKeyField.hidden;
    updateTestButton();
  }
}

function updateModelField() {
  modelField.hidden = !!modelPreset.value;
  model.disabled = modelField.hidden;
}

function showProviderConfig(name) {
  activeProvider = name;
  findModels.hidden = name !== "ollama";
  installedModels.hidden = true;
  provider.value = name;
  const info = MODEL_PROVIDERS[name];
  const config = drafts[name] || {};
  const presets = Object.entries(info.models || {});
  const selected = config.model ?? presets[0]?.[0] ?? "";
  endpointField.hidden = !!info.models;
  baseUrl.value = info.models ? info.baseUrl : config.baseUrl ?? info.baseUrl;
  presetField.hidden = !info.models;
  modelPreset.replaceChildren(...presets.map(([id, label]) => new Option(label, id)), new Option("Custom model ID…", ""));
  modelPreset.value = presets.some(([id]) => id === selected) ? selected : "";
  model.value = modelPreset.value ? "" : selected;
  model.placeholder = name === "ollama" ? "Exact name from ollama list" : "Enter the model ID from your provider";
  updateModelField();
  apiKeyField.hidden = name === "ollama";
  apiKeyLink.hidden = !info.keyUrl;
  if (info.keyUrl) apiKeyLink.href = info.keyUrl;
  else apiKeyLink.removeAttribute("href");
  apiKey.value = apiKeyField.hidden ? "" : config.apiKey || "";
  apiKey.placeholder = name === "anthropic" ? "Paste your Anthropic API key"
    : name === "openai" ? "Paste your OpenAI API key" : "Paste your provider’s API key";
  if (info.models) {
    const keyType = name === "anthropic" ? "a workspace API key" : "an API key";
    providerHint.textContent = `Connects to ${new URL(info.baseUrl).hostname}. Use ${keyType} with access to this model.`;
  } else {
    providerHint.textContent = name === "ollama"
      ? "Start Ollama and find installed models, or enter a name from ollama list. No API key needed."
      : "Enter the API base URL, usually ending in /v1. Your key goes to this endpoint.";
  }
  showStatus();
  setBusy(false);
}

findModels.addEventListener("click", async () => {
  if (activeProvider !== "ollama") return;
  installedModels.hidden = true;
  try {
    const endpoint = providerEndpoint("ollama", readDraft());
    setBusy(true);
    showStatus("Checking local Ollama…");
    const allowed = await chrome.permissions.request({ origins: [new URL(endpoint).origin + "/*"] });
    if (!allowed) throw new Error("Allow access to your local Ollama server to list models.");
    const response = await fetch(endpoint + "/api/tags", {
      credentials: "omit", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (response.status === 403) {
      throw new Error(`Allow chrome-extension://${chrome.runtime.id} in OLLAMA_ORIGINS and restart Ollama.`);
    }
    if (!response.ok) throw new Error(`Ollama returned ${response.status}. Check the endpoint URL.`);
    const data = await response.json();
    const names = (data.models || []).filter(item => !item.remote_model && !item.remote_host)
      .map(item => item.name || item.model).filter(name => typeof name === "string" && name && !/[:-]cloud$/i.test(name));
    if (!names.length) throw new Error("No local models found. Download a chat model in Ollama first.");
    if (activeProvider !== "ollama" || providerEndpoint("ollama", readDraft()) !== endpoint) return;
    installedModels.replaceChildren(new Option("Choose an installed model…", ""), ...names.map(name => new Option(name, name)));
    installedModels.value = names.includes(model.value) ? model.value : "";
    installedModels.hidden = false;
    showStatus();
  } catch (error) {
    showStatus(["TimeoutError", "TypeError"].includes(error.name)
      ? "Could not reach Ollama. Start the app or run ollama serve, then try again." : error.message, true);
  } finally {
    setBusy(false);
  }
});
installedModels.addEventListener("change", () => {
  if (!installedModels.value) return;
  model.value = installedModels.value;
  updateTestButton();
});
baseUrl.addEventListener("input", () => { installedModels.hidden = true; });
model.addEventListener("input", () => { installedModels.value = ""; });

function connectionLabel(name, config) {
  const info = MODEL_PROVIDERS[name];
  const label = info.models && Object.hasOwn(info.models, config.model) && info.models[config.model];
  return label ? label.split(" · ")[0] : `${info.name} · ${config.model}`;
}

function setSavedModel(settings) {
  savedProvider = settings.doitProvider;
  const connections = savedConnections(settings);
  savedConfig = connections[savedProvider];
  const choices = Object.entries(connections).filter(([, config]) => config.model && config.id);
  modelSwitcher.hidden = !savedConfig?.id || choices.length < 2;
  modelShortcut.hidden = !modelSwitcher.hidden;
  modelSwitcher.replaceChildren(...choices.map(([name, config]) =>
    new Option(connectionLabel(name, config), name)), new Option("Manage models…", ""));
  modelSwitcher.value = savedProvider || "";
  activeConnectionId = savedConfig?.id;
  const info = MODEL_PROVIDERS[savedProvider];
  if (info && savedConfig?.model) {
    modelShortcut.textContent = connectionLabel(savedProvider, savedConfig);
    modelShortcut.title = `Model settings — ${info.name}, ${savedConfig.model}`;
  } else {
    modelShortcut.textContent = "Set up a model";
    modelShortcut.title = "Open model settings";
  }
}

modelSwitcher.addEventListener("change", async () => {
  const name = modelSwitcher.value;
  modelSwitcher.value = savedProvider;
  if (isTaskRunning || isListening) return;
  if (!name) return modelShortcut.click();
  try {
    // Activate a saved connection without copying any unsaved API key or
    // endpoint edits into storage. The storage listener updates all views.
    await chrome.storage.local.set({ doitProvider: name });
    taskInput.focus();
  } catch {
    setStatus("Could not switch models. Check your saved connections.");
  }
});

modelShortcut.addEventListener("click", () => {
  selectSettingsPage(settingsPages[0]);
  settingsButton.click();
});
// Keep another open side panel from displaying a stale model or deleted key.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.doitActionSpeed) {
    actionSpeed = changes.doitActionSpeed.newValue || "balanced";
    speedSelect.value = actionSpeed;
  }
  if (area === "local" && changes.doitVoiceMode) {
    voiceMode = changes.doitVoiceMode.newValue || "handsfree";
    voiceSelect.value = voiceMode;
  }
  if (area === "local" && (changes.doitSpeechLanguage || changes.doitLocalSpeech)) {
    if (changes.doitSpeechLanguage) restoreSpeechLanguage(changes.doitSpeechLanguage.newValue);
    if (changes.doitLocalSpeech) localSpeech.checked = changes.doitLocalSpeech.newValue === true;
    checkSpeechPack();
  }
  if (area === "session" && changes.doitPageConsent) {
    pageConsent.checked = changes.doitPageConsent.newValue !== false;
  }
  if (area !== "local" || writingSettings || (!changes.doitProviderConfigs && !changes.doitProvider)) return;
  chrome.storage.local.get(MODEL_SETTING_KEYS).then(settings => {
    if (writingSettings) return;
    const configs = savedConnections(settings);
    if (savedProvider === settings.doitProvider && activeConnectionId === configs[savedProvider]?.id) return;
    setSavedModel(settings);
    if (changes.doitProviderConfigs) drafts = configs;
    else drafts[activeProvider] = readDraft();
    showProviderConfig(Object.hasOwn(MODEL_PROVIDERS, savedProvider) ? savedProvider : "openai");
    if (!settingsView.hidden) showStatus("Model settings changed in another window.");
  }).catch(() => showStatus("Reopen doit to refresh the model settings.", true));
});
popupWidth.addEventListener("input", updatePopupWidthValue);
provider.addEventListener("change", () => {
  drafts[activeProvider] = readDraft();
  showProviderConfig(provider.value);
});
modelPreset.addEventListener("change", () => {
  updateModelField();
  if (!modelField.hidden) model.focus();
  updateTestButton();
});
form.addEventListener("input", event => {
  showStatus();
  if (event.target === baseUrl && activeProvider === "openai-compatible" && apiKey.value) {
    // A custom endpoint must never inherit credentials for a different server.
    apiKey.value = "";
    showStatus("Endpoint edited. Enter the API key for this server.");
  }
  updateTestButton();
});

setBusy(true);
chrome.storage.local.get([...MODEL_SETTING_KEYS, "doitDisplayMode", "doitPopupWidth", "doitActionSpeed", "doitVoiceMode", "doitSpeechLanguage", "doitLocalSpeech"]).then(settings => {
  drafts = savedConnections(settings);
  setSavedModel(settings);
  showProviderConfig(Object.hasOwn(MODEL_PROVIDERS, savedProvider) ? savedProvider : "openai");
  if (settings.doitDisplayMode) displayMode.value = settings.doitDisplayMode;
  speedSelect.value = settings.doitActionSpeed || "balanced";
  actionSpeed = speedSelect.value;
  voiceSelect.value = settings.doitVoiceMode === "single" ? "single" : "handsfree";
  voiceMode = voiceSelect.value;
  restoreSpeechLanguage(settings.doitSpeechLanguage);
  localSpeech.checked = settings.doitLocalSpeech === true;
  checkSpeechPack();
  if (settings.doitPopupWidth) popupWidth.value = settings.doitPopupWidth;
  updatePopupWidthValue();
}).catch(() => {
  showProviderConfig("openai");
  showStatus("Could not load saved settings.", true);
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  showStatus();
  try {
    const name = activeProvider;
    const config = { ...validateConnection(name, readDraft()), id: crypto.randomUUID() };
    setBusy(true);
    const origin = `${new URL(config.baseUrl).origin}/*`;
    const granted = await chrome.permissions.request({ origins: [origin] });
    if (!granted) throw new Error("Endpoint access was denied. Settings were not saved.");

    // Merge only the submitted provider, never another provider's unsaved draft.
    const previous = await chrome.storage.local.get(MODEL_SETTING_KEYS);
    const settings = {
      doitProvider: name,
      doitProviderConfigs: { ...savedConnections(previous), [name]: config },
    };
    writingSettings = true;
    await chrome.storage.local.set(settings);
    if (previous.doitBaseUrl || previous.doitApiKey || previous.doitModel) {
      await chrome.storage.local.remove(["doitBaseUrl", "doitModel", "doitApiKey"]);
    }
    drafts[name] = config;
    setSavedModel(settings);
    showProviderConfig(name);
    showStatus(`Saved. ${config.model} is active.`);
  } catch (error) {
    showStatus(error.message || "Could not save settings.", true);
  } finally {
    writingSettings = false;
    setBusy(false);
  }
});

testConnection.addEventListener("click", async () => {
  setBusy(true);
  showStatus("Testing the saved model…");
  const start = performance.now();
  const connectionId = activeConnectionId;
  try {
    const result = await sendMessage({ type: "DOIT_TEST_MODEL", connectionId });
    if (!result?.ok || connectionId !== activeConnectionId) throw new Error("Connection changed. Test the active model again.");
    const elapsed = ((performance.now() - start) / 1000).toFixed(1);
    showStatus(`Connected. ${savedConfig.model} replied in ${elapsed} s.`);
  } catch (error) {
    showStatus(error.message || "Could not test this model.", true);
  } finally {
    setBusy(false);
  }
});

clearSettingsButton.addEventListener("click", async () => {
  try {
    setBusy(true);
    const settings = await chrome.storage.local.get(MODEL_SETTING_KEYS);
    const origins = new Set();
    for (const config of Object.values(savedConnections(settings))) {
      if (!config?.baseUrl || !config.model) continue;
      try {
        origins.add(`${new URL(config.baseUrl).origin}/*`);
      } catch {
        continue;
      }
    }
    writingSettings = true;
    await chrome.storage.local.remove(MODEL_SETTING_KEYS);
    drafts = {};
    setSavedModel({});
    const removed = await Promise.all([...origins].map(origin =>
      chrome.permissions.remove({ origins: [origin] }).catch(() => false)));
    showProviderConfig("openai");
    showStatus(removed.every(Boolean)
      ? "Saved models and keys deleted."
      : "Saved models and keys deleted. Check remaining site permissions in Chrome.");
  } catch (error) {
    showStatus(error.message || "Could not delete saved model settings.", true);
  } finally {
    writingSettings = false;
    setBusy(false);
  }
});

displaySettingsForm.addEventListener("submit", async event => {
  event.preventDefault();
  displayStatus.textContent = "";
  try {
    if (!["popup", "sidepanel", "floating"].includes(displayMode.value)) throw new Error("Choose how to open doit.");
    if (!await checkSpeechPack()) {
      speechHint.scrollIntoView({ block: "center" });
      throw new Error("Settings unchanged. Check the speech language above.");
    }
    await chrome.storage.local.set({
      doitDisplayMode: displayMode.value,
      doitActionSpeed: speedSelect.value,
      doitVoiceMode: voiceSelect.value,
      doitSpeechLanguage: speechLanguage.value,
      doitLocalSpeech: localSpeech.checked,
      doitPopupWidth: Math.min(720, Math.max(320, Number(popupWidth.value))),
    });
    actionSpeed = speedSelect.value;
    voiceMode = voiceSelect.value;
    displayStatus.textContent = `Saved. Speech will use ${speechLocale(speechLanguage.value)}${localSpeech.checked ? " on this device" : ""}. Display changes apply next time you open doit.`;
    displayStatus.scrollIntoView({ block: "nearest" });
  } catch (error) {
    displayStatus.textContent = error.message || "Could not save display settings.";
  }
});

const settingsPages = document.querySelectorAll(".settings-nav button");
function selectSettingsPage(selected) {
  for (const button of settingsPages) {
    const active = button === selected;
    button.setAttribute("aria-pressed", String(active));
    document.getElementById(button.getAttribute("aria-controls")).hidden = !active;
  }
  settingsView.scrollTop = 0;
}
for (const button of settingsPages) {
  button.addEventListener("click", () => selectSettingsPage(button));
}
