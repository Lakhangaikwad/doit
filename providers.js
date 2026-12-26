// Shared by the settings pages and the classic Manifest V3 service worker.
// Providers with presets always use their own fixed HTTPS endpoint.
const MODEL_PROVIDERS = {
  openai: {
    name: "OpenAI",
    keyUrl: "https://platform.openai.com/api-keys",
    baseUrl: "https://api.openai.com/v1",
    models: {
      "gpt-5.4-mini": "GPT-5.4 mini · Fast",
      "gpt-6.1-terra": "GPT-6.1 Terra",
      "gpt-6.2-sol": "GPT-6.2 Sol",
      "gpt-6.3-astra": "GPT-6.3 Astra",
    },
  },
  anthropic: {
    name: "Claude (Anthropic)",
    keyUrl: "https://platform.claude.com/keys/api-keys",
    baseUrl: "https://api.anthropic.com/v1",
    models: {
      "claude-haiku-5-5": "Claude Haiku 5.5 · Fast",
      "claude-sonnet-5-6": "Claude Sonnet 5.6",
      "claude-opus-5-6": "Claude Opus 5.6",
      "claude-sonnet-4-6": "Claude Sonnet 4.6",
      "claude-haiku-4-5-20251001": "Claude Haiku 4.5",
    },
  },
  ollama: { name: "Ollama", baseUrl: "http://localhost:11434" },
  "openai-compatible": { name: "OpenAI-compatible API", baseUrl: "https://api.openai.com/v1" },
};

const MODEL_SETTING_KEYS = ["doitProvider", "doitProviderConfigs", "doitBaseUrl", "doitModel", "doitApiKey"];

function savedConnections(settings) {
  const configs = {};
  for (const name of Object.keys(MODEL_PROVIDERS)) {
    const saved = settings.doitProviderConfigs?.[name];
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      configs[name] = saved;
    } else if (name === settings.doitProvider && settings.doitBaseUrl) {
      // Older installations only stored the active connection.
      configs[name] = { baseUrl: settings.doitBaseUrl, model: settings.doitModel, apiKey: settings.doitApiKey || "" };
    }
  }
  return configs;
}

function providerEndpoint(name, config) {
  if (!Object.hasOwn(MODEL_PROVIDERS, name) || !config) {
    throw new Error("Choose and save a model in Settings first.");
  }
  const provider = MODEL_PROVIDERS[name];
  let url;
  try {
    url = new URL(provider.models ? provider.baseUrl : config.baseUrl);
  } catch {
    throw new Error("Enter a valid endpoint URL.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (name === "ollama" && !local) throw new Error("Ollama must run on localhost.");
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("Remote model endpoints must use HTTPS.");
  }
  if (url.hostname.includes("*")) throw new Error("Enter a single endpoint host without wildcards.");
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Use a base URL without credentials, query parameters or a fragment.");
  }
  return url.href.replace(/\/+$/, "");
}

function validateConnection(name, config) {
  const baseUrl = providerEndpoint(name, config);
  const model = config.model?.trim();
  const apiKey = name === "ollama" ? "" : config.apiKey?.trim();
  if (!model) throw new Error("Enter a model ID.");
  if (name !== "ollama" && !apiKey) throw new Error("Enter your API key.");
  return { baseUrl, model, apiKey };
}
