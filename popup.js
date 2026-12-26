const taskInput = document.getElementById("taskInput");
const pageConsent = document.getElementById("pageConsent");
const micButton = document.getElementById("micButton");
const settingsButton = document.getElementById("settingsButton");
const chatView = document.getElementById("chatView");
const settingsView = document.getElementById("settingsView");
const status = document.getElementById("status");
const chatMessages = document.getElementById("chatMessages");
const chatTranscript = document.getElementById("chatTranscript");
const proposalSection = document.getElementById("proposalSection");
const proposalType = document.getElementById("proposalType");
const proposalTitle = document.getElementById("proposalTitle");
const proposalReason = document.getElementById("proposalReason");
const proposalDetail = document.getElementById("proposalDetail");
const approveButton = document.getElementById("approveButton");
const allowSiteButton = document.getElementById("allowSiteButton");
const sourcesSection = document.getElementById("sourcesSection");
const sourcesCount = document.getElementById("sourcesCount");
const sources = document.getElementById("sources");
const conversationLogStatus = document.getElementById("conversationLogStatus");
const exportConversationLogsButton = document.getElementById("exportConversationLogsButton");
const clearConversationLogsButton = document.getElementById("clearConversationLogsButton");
const MAX_AUTO_ACTIONS = 10;
const MAX_SAVED_CONVERSATIONS = 100;
const MAX_LOG_TEXT_LENGTH = 1000;
const MAX_EARLIER_REQUESTS = 4;
const UTTERANCE_PAUSE = 900;
const VOICE_IDLE_LIMIT = 60000;
const SUBMIT_REVIEW_TIME = 3000;
const USER_IDLE_TIME = 1200;
const STOP_PHRASE = /^(?:please |कृपया )?(?:stop|cancel|never ?mind|रुको|रुक जाओ|रोक दो|रोकें|थांब|थांबा|बंद कर[ोा]?|स्टॉप|ruko|ruk jao|rok do|thamb|thamba)(?: it| that)?(?: please)?[.!।]?$/i;
const GAVE_UP = /\b(?:can(?:no|['’])t|couldn['’]t|could not|unable to|not (?:find|found|visible|listed)|no (?:link|match|result)|don['’]t see)\b/i;
const FIND_OR_OPEN = /\b(?:open|go to|take me|visit|play|watch|find|search|look (?:for|up)|show me|read|navigate)\b/i;
const FILL_REQUEST = /\b(?:fill|enter|type|write|put|set|select|choose|pick|tick|complete|submit|send|apply|book|reply|comment|message|compose|draft|update|change|add)\b/i;
const POST_LABEL = /^(?:post|publish|comment|reply|share|tweet|apply|book)\b/i;
const CONTINUE_PHRASE = /^(?:please )?(?:continue|keep going|go on|resume)(?: please)?[.!]?$/i;
const SCROLL_PHRASE = /^(?:please )?scroll (up|down)(?: a bit| a little| more| again)?(?: please)?[.!]?$/i;

function scrollDirection(task) {
  const english = SCROLL_PHRASE.exec(task);
  if (english) return english[1].toLowerCase();
  const command = task.toLowerCase().replace(/^(?:please|कृपया)\s+/, "").replace(/[.!।]$/, "");
  const match = /^(नीचे|खाली|neeche|niche|khali|ऊपर|वर|upar|var)\s+(?:(?:स्क्रॉल|स्क्रोल|scroll)\s+(?:करो|करें|कर|करा|karo|kara|kar)|जाओ|जा|जायें|jao|ja)$/.exec(command);
  if (!match) return null;
  return ["नीचे", "खाली", "neeche", "niche", "khali"].includes(match[1]) ? "down" : "up";
}

function speechLocale(preference) {
  const browser = globalThis.navigator?.language || "en-IN";
  if (preference === "browser") return browser;
  return preference || (/^en(-|$)/i.test(browser) ? "en-IN" : browser);
}

async function speechPackState(api, lang) {
  if (!api?.available || !("processLocally" in api.prototype)) return "unavailable";
  try {
    return await api.available({ langs: [lang], processLocally: true });
  } catch {
    return "unavailable";
  }
}

let taskState = { id: "", createdAt: "", task: "", steps: [], visited: [], chat: [] };
const sourceTab = globalThis.location?.search && new URLSearchParams(location.search).get("tabId");
const pinnedTabId = sourceTab && /^\d+$/.test(sourceTab) ? Number(sourceTab) : null;
let actionSpeed = "balanced";
// "handsfree" keeps the mic on between requests; "single" sends one request.
let voiceMode = "handsfree";
let activeTabId = null;
let taskOrigin = null;
let activeConnectionId;
let taskConnectionId;
let currentPage = null;
let pendingProposal = null;
let speechRecognition = null;
let isListening = false;
let isTaskRunning = false;
let activeRun = null;

function sendMessage(message) {
  if (["DOIT_CLICK_ELEMENT", "DOIT_FILL_FIELD", "DOIT_FILL_FORM", "DOIT_SEARCH", "DOIT_SUBMIT_FORM"].includes(message.type)) {
    message = { ...message, actionSpeed };
  }
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else if (response?.error) reject(new Error(response.error));
      else resolve(response);
    });
  });
}

function checkTaskOrigin(url) {
  if (!url || new URL(url).origin !== taskOrigin) {
    throw new Error("The tab left the original site. Start a new task on this page.");
  }
}

async function getTaskTab() {
  const tab = await chrome.tabs.get(activeTabId);
  if (tab.active === false) throw new Error("The original tab is no longer active. Return to it before continuing.");
  if (activeRun?.stopped) throw new Error("Task stopped.");
  if (taskConnectionId !== activeConnectionId) throw new Error("The model connection changed. Send again to use the new settings.");
  checkTaskOrigin(tab.url);
  if (tab.pendingUrl) checkTaskOrigin(tab.pendingUrl);
  if (!pageConsent.checked) throw new Error("Page content access is off. Turn it back on in Settings to continue.");
  return tab;
}

async function sendTaskMessage(message) {
  const run = activeRun;
  await getTaskTab();
  if (run?.stopped) throw new Error("Task stopped.");
  const request = sendMessage({ ...message, runId: run?.id });
  // Discard late model replies. Wait for an already dispatched page action to
  // settle before starting a replacement so actions never overlap.
  const response = run && message.type === "DOIT_ASK_MODEL"
    ? await Promise.race([request, run.interrupted])
    : await request;
  if (run?.stopped) throw new Error("Task stopped.");
  return response;
}

function setStatus(message, loading = false) {
  status.textContent = message;
  status.classList.toggle("is-loading", loading);
  if (typeof updateControls === "function") updateControls();
}

function setListeningState(listening) {
  isListening = listening;
  micButton.classList.toggle("is-listening", listening);
  micButton.setAttribute("aria-pressed", String(listening));
  micButton.setAttribute("aria-label", listening ? "Stop voice input" : "Start voice input");
  micButton.title = listening ? voiceMode === "handsfree" ? "Turn off the microphone" : "Click to stop and send your voice request." : "Voice input uses browser speech recognition; audio may be processed by its speech service.";
  taskInput.readOnly = listening;
  micButton.disabled = false;
  if (typeof updateControls === "function") updateControls();
}

function speechErrorMessageFor(code) {
  const messages = {
    "audio-capture": "No microphone was found. Connect a microphone and try again.",
    "network": "The browser couldn't reach its speech recognition service.",
    "no-speech": "No speech was detected. Click the mic to try again.",
    "service-not-allowed": "The browser's speech recognition service is unavailable or not allowed.",
    "language-not-supported": "This speech language is unavailable. Choose another in Settings → Controls.",
    "aborted": "Voice input was canceled.",
  };
  return messages[code] || "Voice input failed. Check microphone access and try again.";
}

async function openMicrophoneSetup() {
  // A toolbar popup closes when Chrome moves focus to the permission UI.
  // Use a top-level page on our own extension origin for the permission request.
  const url = chrome.runtime.getURL("microphone.html");
  setStatus("Allow microphone access in the setup window, then click the mic here again.");
  try {
    await chrome.windows.create({ url, type: "popup", focused: true, width: 440, height: 550 });
  } catch {
    try {
      await chrome.tabs.create({ url });
    } catch {
      setStatus("Could not open microphone setup. Check microphone access in your browser settings.");
    }
  }
}

async function toggleVoiceInput() {
  if (micButton.disabled) return;
  const handsFree = voiceMode === "handsfree";
  // In hands-free mode a running task continues until the user says otherwise.
  if (isTaskRunning && !handsFree) await stopTask();
  if (isListening) {
    if (speechRecognition) speechRecognition.closing = true;
    try {
      speechRecognition?.stop();
    } catch (error) {
      setListeningState(false);
      setStatus(error.message || "Could not stop voice input.");
    }
    return;
  }

  const SpeechRecognitionApi = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognitionApi) {
    setStatus("Voice input isn't supported in this browser. Try a recent version of Chrome or Edge.");
    return;
  }

  micButton.disabled = true;
  try {
    // Read at mic start so a saved local-only preference also applies when
    // another open panel changed it or settings are still loading.
    const prefs = await chrome.storage.local.get(["doitSpeechLanguage", "doitLocalSpeech"]);
    const language = speechLocale(prefs.doitSpeechLanguage);
    const localOnly = prefs.doitLocalSpeech === true;
    if (localOnly && await speechPackState(SpeechRecognitionApi, language) !== "available") {
      setStatus(`On-device speech for ${language} isn't ready. Check the language pack in Settings → Controls.`);
      return;
    }
    let permission;
    try {
      permission = await navigator.permissions?.query({ name: "microphone" });
    } catch {
      // Older implementations can start recognition but cannot query this permission.
    }
    if (permission && permission.state !== "granted") {
      await openMicrophoneSetup();
      return;
    }
    if (isTaskRunning && !handsFree) return;
    if (!isTaskRunning) {
      // Ask while the mic click still counts as a user gesture.
      try {
        await requestSiteAccess((await getActiveTab()).url);
      } catch {
        // The task explains a missing page or permission when it starts.
      }
    }

    const recognition = new SpeechRecognitionApi();
    speechRecognition = recognition;
    let speechBaseText = taskInput.value.trim();
    recognition.draft = taskInput.value;
    let speechFinalText = "";
    let utteranceTimer = null;
    let lastHeard = Date.now();
    // Chrome may leave recognition running indefinitely without an end event.
    let idleTimer;
    const resetIdleTimer = () => {
      if (!handsFree) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (speechRecognition !== recognition || Date.now() - lastHeard < VOICE_IDLE_LIMIT) return;
        endVoice("Microphone off after a minute of silence.");
        recognition.abort();
      }, VOICE_IDLE_LIMIT);
    };
    resetIdleTimer();
    let startedAt = 0;
    let quickEnds = 0;
    const sendUtterance = () => {
      clearTimeout(utteranceTimer);
      const transcript = speechFinalText.trim();
      if (speechRecognition !== recognition || !transcript) return;
      const request = [speechBaseText, transcript].filter(Boolean).join(" ");
      speechBaseText = "";
      speechFinalText = "";
      recognition.draft = "";
      taskInput.value = request;
      runTask(request);
    };
    recognition.lang = language;
    if (localOnly) recognition.processLocally = true;
    recognition.continuous = handsFree;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => {
      startedAt = Date.now();
      if (speechRecognition !== recognition || isTaskRunning) return;
      setStatus(handsFree
        ? "Listening. Say what to do, and keep talking to change it."
        : "Listening. Speak your request or click the mic to stop.");
    };
    recognition.onresult = event => {
      if (speechRecognition !== recognition) return;
      lastHeard = Date.now();
      resetIdleTimer();
      let interimText = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result[0]?.transcript?.trim();
        if (!transcript) continue;
        if (result.isFinal) speechFinalText = [speechFinalText, transcript].filter(Boolean).join(" ");
        else interimText = [interimText, transcript].filter(Boolean).join(" ");
      }
      taskInput.value = [speechBaseText, speechFinalText, interimText].filter(Boolean).join(" ");
      if (typeof updateControls === "function") updateControls();
      if (!handsFree) return;
      clearTimeout(utteranceTimer);
      // "Stop" must not wait for the end of the sentence.
      if (isTaskRunning && STOP_PHRASE.test(interimText) && !speechFinalText) stopTask();
      if (speechFinalText && !interimText) utteranceTimer = setTimeout(sendUtterance, UTTERANCE_PAUSE);
    };
    recognition.onerror = event => {
      if (speechRecognition !== recognition) return;
      // Chrome reports silence as an error, then ends the session. onend restarts it.
      if (handsFree && event.error === "no-speech") return;
      clearTimeout(utteranceTimer);
      speechRecognition = null;
      setListeningState(false);
      if (event.error === "not-allowed") openMicrophoneSetup();
      else setStatus(speechErrorMessageFor(event.error));
    };
    recognition.onend = () => {
      if (speechRecognition !== recognition) return;
      if (handsFree && !recognition.closing) {
        sendUtterance();
        quickEnds = Date.now() - startedAt < 1000 ? quickEnds + 1 : 0;
        const idle = Date.now() - lastHeard >= VOICE_IDLE_LIMIT;
        if (!idle && quickEnds < 3) {
          setTimeout(() => {
            if (speechRecognition !== recognition) return;
            try {
              recognition.start();
            } catch (error) {
              endVoice(error.message || "Voice input stopped. Click the mic to turn it back on.");
            }
          }, 200);
          return;
        }
        endVoice(idle ? "Microphone off after a minute of silence." : "Voice input stopped. Click the mic to turn it back on.");
        return;
      }
      clearTimeout(utteranceTimer);
      const transcript = speechFinalText.trim();
      speechRecognition = null;
      setListeningState(false);
      if (!transcript) {
        if (handsFree) {
          if (!isTaskRunning) setStatus("");
          return;
        }
        setStatus("No speech was detected. Click the mic to try again.");
        return;
      }
      taskInput.value = [speechBaseText, transcript].filter(Boolean).join(" ");
      setStatus("Sending your voice request...");
      runTask();
    };
    setListeningState(true);
    if (!isTaskRunning) setStatus("Starting microphone...");
    recognition.start();
  } catch (error) {
    speechRecognition = null;
    setListeningState(false);
    if (error.name === "NotAllowedError" || error.name === "SecurityError") await openMicrophoneSetup();
    else setStatus(error.message || "Could not start voice input.");
  } finally {
    micButton.disabled = false;
  }
}

function endVoice(message) {
  speechRecognition = null;
  setListeningState(false);
  if (!isTaskRunning) setStatus(message);
  else if (typeof updateControls === "function") updateControls();
}

function makeChatMessage(role, text, isError = false) {
  const message = document.createElement("div");
  message.className = `chat-message ${role}${isError ? " error" : ""}`;
  const author = document.createElement("span");
  author.className = "message-author";
  author.textContent = role === "user" ? "You" : "doit.";
  const bubble = document.createElement("div");
  bubble.className = "message-bubble";
  bubble.textContent = text;
  message.append(author, bubble);
  return message;
}

function positionChat() {
  const history = document.getElementById("chatMain").classList.contains("expanded");
  chatMessages.scrollTop = history ? chatMessages.scrollHeight : 0;
  if (pendingProposal) proposalSection.scrollIntoView?.({ block: "start" });
}

function renderChat() {
  chatTranscript.replaceChildren();
  taskState.chat.forEach(item => {
    chatTranscript.append(makeChatMessage(item.role, item.text, item.error));
  });
  if (typeof updateControls === "function") updateControls();
  positionChat();
}

async function addChatMessage(role, text, isError = false) {
  const item = { role, text, error: isError };
  taskState.chat.push(item);
  taskState.chat = taskState.chat.slice(-40);
  chatTranscript.append(makeChatMessage(role, text, isError));
  if (chatTranscript.childElementCount > 40) chatTranscript.firstElementChild.remove();
  if (typeof updateControls === "function") updateControls();
  positionChat();
  await persistTaskState();
}

function limitedLogText(value) {
  const text = String(value || "");
  return text.length > MAX_LOG_TEXT_LENGTH ? `${text.slice(0, MAX_LOG_TEXT_LENGTH)}…` : text;
}

async function saveConversationLog() {
  if (!taskState.id) return;
  const { doitConversationLogs = [] } = await chrome.storage.local.get("doitConversationLogs");
  const now = new Date().toISOString();
  const log = {
    id: taskState.id,
    createdAt: taskState.createdAt || now,
    updatedAt: now,
    task: limitedLogText(taskState.task),
    chat: (taskState.chat || []).slice(-40).map(item => ({
      role: item.role,
      text: limitedLogText(item.text),
      ...(item.error ? { error: true } : {}),
    })),
    events: (taskState.steps || []).slice(-8).map(item => limitedLogText(item.result)),
  };
  const previousLogs = Array.isArray(doitConversationLogs) ? doitConversationLogs : [];
  const updatedLogs = [
    log,
    ...previousLogs.filter(item => item && item.id !== log.id),
  ]
    .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))
    .slice(0, MAX_SAVED_CONVERSATIONS);
  await chrome.storage.local.set({ doitConversationLogs: updatedLogs });
  if (conversationLogStatus) {
    conversationLogStatus.textContent = `${updatedLogs.length} conversation${updatedLogs.length === 1 ? "" : "s"} stored locally.`;
  }
}

async function persistTaskState() {
  await chrome.storage.session.set({ doitTask: taskState });
  try {
    await saveConversationLog();
  } catch (error) {
    const message = `Could not save the local conversation log: ${error.message || "storage is unavailable."}`;
    if (conversationLogStatus) conversationLogStatus.textContent = message;
    setStatus(message);
  }
}

async function refreshConversationLogStatus() {
  if (!conversationLogStatus) return;
  try {
    const { doitConversationLogs = [] } = await chrome.storage.local.get("doitConversationLogs");
    const count = Array.isArray(doitConversationLogs) ? doitConversationLogs.length : 0;
    conversationLogStatus.textContent = count
      ? `${count} conversation${count === 1 ? "" : "s"} stored locally.`
      : "No conversation logs yet. Logs stay in this browser profile.";
  } catch (error) {
    conversationLogStatus.textContent = error.message || "Could not read conversation logs.";
  }
}

async function exportConversationLogs() {
  try {
    const { doitConversationLogs = [] } = await chrome.storage.local.get("doitConversationLogs");
    if (!Array.isArray(doitConversationLogs) || !doitConversationLogs.length) {
      conversationLogStatus.textContent = "There are no conversation logs to export yet.";
      return;
    }
    const blob = new Blob([JSON.stringify(doitConversationLogs, null, 2)], { type: "application/json" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `doit-conversation-logs-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    conversationLogStatus.textContent = `Exported ${doitConversationLogs.length} conversation log${doitConversationLogs.length === 1 ? "" : "s"}.`;
  } catch (error) {
    conversationLogStatus.textContent = error.message || "Could not export conversation logs.";
  }
}

async function clearConversationLogs() {
  if (!window.confirm("Delete all saved doit conversation logs from this browser profile?")) return;
  try {
    await chrome.storage.local.remove("doitConversationLogs");
    taskState.id = "";
    taskState.createdAt = "";
    await chrome.storage.session.set({ doitTask: taskState });
    conversationLogStatus.textContent = "Saved conversation logs deleted.";
  } catch (error) {
    conversationLogStatus.textContent = error.message || "Could not delete conversation logs.";
  }
}

function permissionPattern(url) {
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("doit only works on HTTP or HTTPS pages.");
  return `${parsed.origin}/*`;
}

async function requestSiteAccess(url) {
  const pattern = permissionPattern(url);
  const allowed = await chrome.permissions.contains({ origins: [pattern] });
  if (activeRun?.stopped) return false;
  if (allowed) return true;
  // Speech is not a user gesture, so Chrome only shows its prompt after a click.
  if (globalThis.navigator?.userActivation?.isActive !== false) {
    try {
      return await chrome.permissions.request({ origins: [pattern] });
    } catch (error) {
      if (!/user gesture/i.test(error.message || "")) throw error;
    }
  }
  return activeRun ? waitForAccessClick(activeRun, pattern) : false;
}

async function waitForAccessClick(run, pattern) {
  const host = new URL(pattern.slice(0, -1)).hostname;
  let answer;
  const answered = new Promise((resolve, reject) => { answer = { resolve, reject }; });
  allowSiteButton.onclick = () => {
    // Request first: any wait here would use up the click.
    chrome.permissions.request({ origins: [pattern] }).then(answer.resolve, answer.reject);
  };
  allowSiteButton.hidden = false;
  setStatus(`Click Allow site so I can work on ${host}.`);
  try {
    return await Promise.race([answered, run.interrupted]) === true;
  } finally {
    allowSiteButton.hidden = true;
    allowSiteButton.onclick = null;
  }
}

async function getActiveTab() {
  const query = document.body.classList.contains("sidepanel-page")
    ? { active: true, lastFocusedWindow: true }
    : { active: true, currentWindow: true };
  const tab = pinnedTabId === null ? (await chrome.tabs.query(query))[0] : await chrome.tabs.get(pinnedTabId);
  if (tab?.active === false) throw new Error("Switch back to the tab linked to this window.");
  if (!tab || !Number.isInteger(tab.id) || typeof tab.url !== "string") {
    throw new Error("I couldn't identify the active page. Switch to a regular webpage tab in this window and reopen doit.");
  }
  permissionPattern(tab.url);
  return tab;
}

function renderSources() {
  sources.replaceChildren(...taskState.visited.map(item => {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = item.url;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = item.title || item.url;
    li.append(link);
    return li;
  }));
  sourcesCount.textContent = taskState.visited.length ? `(${taskState.visited.length})` : "";
  sourcesSection.hidden = taskState.visited.length === 0;
}

function normalizeInteractionText(value) {
  return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
}

// Links with one name and destination are one choice, however often they appear.
function uniqueTargets(items) {
  return items.filter((item, index) => item.kind !== "same-site-link" || index === items.findIndex(other =>
    other.kind === item.kind && other.href === item.href
    && normalizeInteractionText(other.label) === normalizeInteractionText(item.label)));
}

// A shortcut proposes a step, then goes through the same live target,
// approval, interruption and verification checks as a model proposal.
function localStep(task, page, guiding) {
  const command = task.trim().replace(/^please\s+/i, "");
  if (/[;\n]|\b(?:then|and|instead|after|before|except|unless)\b/i.test(command)) return null;
  const click = /^(?:click(?: on)?|press|tap|open|go to|highlight|point (?:to|at))\s+(.+)$/i.exec(command);
  if (click && (guiding || !/^(?:highlight|point)\b/i.test(command))) {
    const name = normalizeInteractionText(click[1].replace(/[.!]$/, "").replace(/^["“](.*)["”]$/, "$1"));
    const exact = label => uniqueTargets((page.interactions || []).filter(item => normalizeInteractionText(item.label) === label));
    let matches = exact(name);
    if (!matches.length) {
      const role = / (button|link|tab)$/.exec(name)?.[1];
      const short = name.replace(/^the /, "").replace(/ (button|link|tab)$/, "");
      if (short && short !== name) matches = exact(short).filter(item => !role || item.role === role);
    }
    if (matches.length !== 1) return null;
    const [item] = matches;
    return { type: "click_element", targetName: item.label, targetRole: item.role, targetScope: item.scope,
      targetContext: item.context, reason: guiding ? "Here’s the requested control." : "Exact label match." };
  }
  if (guiding) return null;
  const fields = page.fields || [];
  const search = /^search for\s+(.{1,500})$/i.exec(command);
  if (search) {
    const matches = fields.filter(field => field.searchable);
    const [field] = matches;
    const form = field && page.forms?.find(item => item.index === field.formIndex);
    if (matches.length === 1 && !isCommentIntent(task)
      && (field.formIndex === -1 || (form?.submittable && form.searchable && form.fields.length === 1))) {
      return { type: "search", fieldIndex: field.index, value: search[1], reason: "Using the page search." };
    }
  }
  const fill = /^(?:fill\s+(.+?)\s+with|set\s+(.+?)\s+to)\s+(.+)$/i.exec(command);
  const type = /^(?:enter|type)\s+(.+?)\s+(?:in|into)\s+(.+)$/i.exec(command);
  if (fill || type) {
    const label = normalizeInteractionText(fill ? fill[1] || fill[2] : type[2]);
    const value = (fill ? fill[3] : type[1]).replace(/^["“](.*)["”]$/, "$1");
    const matches = fields.filter(field => normalizeInteractionText(field.label) === label);
    const [field] = matches;
    if (matches.length === 1 && !field.searchable && !field.userOnly && value.length <= 2000
      && ["text", "textarea", "email", "tel", "number", "date", "url"].includes(field.type)
      && (!isCommentIntent(task) || isCommentField(field))) {
      return { type: "fill_form", fields: [{ fieldIndex: field.index, value }], reason: "Exact field match." };
    }
  }
  return fields.length ? globalThis.doitMatch.assignment(task, fields) : null;
}

function resolveClickTarget(proposal, page) {
  const interactions = page.interactions || [];
  const targetName = normalizeInteractionText(proposal.targetName);
  const targetRole = normalizeInteractionText(proposal.targetRole);
  if (targetName) {
    const named = interactions.filter(item => normalizeInteractionText(item.label) === targetName
      && (!targetRole || normalizeInteractionText(item.role) === targetRole));
    const matches = uniqueTargets(named.filter(item =>
      (!proposal.targetScope || normalizeInteractionText(item.scope) === normalizeInteractionText(proposal.targetScope))
      && (!proposal.targetContext || normalizeInteractionText(item.context) === normalizeInteractionText(proposal.targetContext))));
    if (matches.length) return { control: matches.length === 1 ? matches[0] : null, matchCount: matches.length };
    // Models often shorten long link names or miscopy the surrounding text.
    // Only links get this leeway, because opening one changes nothing.
    const links = interactions.filter(item => item.kind === "same-site-link");
    const sameName = uniqueTargets(links.filter(item => normalizeInteractionText(item.label) === targetName));
    const partial = sameName.length || targetName.length < 4 ? sameName
      : uniqueTargets(links.filter(item => normalizeInteractionText(item.label).includes(targetName)));
    const destinations = new Set(partial.map(item => item.href));
    return { control: destinations.size === 1 ? partial[0] : null, matchCount: destinations.size };
  }

  const indexed = interactions.find(item => item.index === proposal.elementIndex);
  if (!indexed) return { control: null, matchCount: 0 };
  const matches = interactions.filter(item => normalizeInteractionText(item.label) === normalizeInteractionText(indexed.label)
    && normalizeInteractionText(item.role) === normalizeInteractionText(indexed.role)
    && normalizeInteractionText(item.scope) === normalizeInteractionText(indexed.scope)
    && normalizeInteractionText(item.context) === normalizeInteractionText(indexed.context)
    && item.kind === indexed.kind
    && item.href === indexed.href);
  return { control: matches.length === 1 ? indexed : null, matchCount: matches.length };
}

function isCategoryNavigationIntent(task) {
  return /\b(categor(?:y|ies)|folders?|mailboxes?|tabs?)\b/i.test(task);
}

function isCommentIntent(task) {
  return /\b(comment|reply|replies)\b/i.test(task);
}

function isCommentField(field) {
  return !!field
    && !field.searchable
    && /\b(comment|reply)\b/i.test(field.label || "");
}

function isSafeCategoryTarget(control) {
  const label = normalizeInteractionText(control.label);
  const scope = normalizeInteractionText(control.scope);
  const context = normalizeInteractionText(control.context);
  const isNavigation = ["link", "tab", "menuitem"].includes(normalizeInteractionText(control.role))
    || /\b(navigation|sidebar|tablist|category|folder|label)\b/.test(scope);
  const isMessageAction = /\b(star|unstar|add star|remove star)\b/.test(label)
    || /\b(message row|conversation row|email row|mail row)\b/.test(`${scope} ${context}`);
  return isNavigation && !isMessageAction;
}

// Accept an option by its text, because models often return the visible label.
function resolveFieldValue(field, value) {
  if (field.type === "checkbox") return /^(?:true|yes|on|checked|1)$/i.test(value.trim()) ? "true" : "false";
  if (!["select", "radio"].includes(field.type)) return value;
  return (field.options.find(option => option.value === value)
    || globalThis.doitMatch.choose(field.options, value))?.value ?? null;
}

function hasFieldValue(field, value) {
  const option = field.options?.find(item => item.value === value);
  const current = String(field.currentValue ?? "");
  const expected = option ? option.label : value.slice(0, 200);
  return current === expected || current.replace(/\s+/g, " ").trim() === expected.replace(/\s+/g, " ").trim();
}

function findField(page, { fieldIndex, label }) {
  const fields = page.fields || [];
  const named = fields.filter(item => item.label === label);
  return named.find(item => item.index === fieldIndex) || (named.length === 1 ? named[0] : undefined);
}

function hideProposal() {
  proposalSection.hidden = true;
  pendingProposal = null;
}

function showProposal(proposal, page) {
  proposalSection.hidden = false;
  proposalReason.textContent = proposal.reason;
  proposalDetail.hidden = true;
  pendingProposal = proposal;
  if (proposal.type === "fill_field") {
    const field = page.fields?.find(item => item.index === proposal.fieldIndex);
    if (!field) {
      hideProposal();
      setStatus("The model selected a field that is not on this page. Try again.");
      return;
    }
    if (field.type === "select" && !field.options.some(option => option.value === proposal.value)) {
      hideProposal();
      setStatus("The model selected an option that is not available in that field. Try again.");
      return;
    }
    pendingProposal.fieldLabel = field.label;
    proposalType.textContent = "REVIEW FIELD";
    proposalTitle.textContent = `Fill: ${field.label}`;
    proposalDetail.textContent = `Value to enter: ${proposal.value}`;
    proposalDetail.hidden = false;
    approveButton.textContent = "Fill this field";
  }
  if (proposal.type === "fill_form") {
    proposalType.textContent = "REVIEW FORM";
    proposalTitle.textContent = `Fill ${proposal.entries.length} ${proposal.entries.length === 1 ? "field" : "fields"}`;
    proposalDetail.textContent = proposal.entries.map(item => `${item.label}: ${item.shown}`).join("\n");
    proposalDetail.hidden = false;
    approveButton.textContent = "Fill in";
  }
  if (proposal.type === "click_element") {
    proposalType.textContent = "NEEDS YOUR OK";
    proposalTitle.textContent = `Press “${proposal.target.label}”`;
    approveButton.textContent = `Press “${proposal.target.label.slice(0, 40)}”`;
  }
}

function snapshotPageState(page) {
  return {
    url: page.url,
    title: page.title,
    text: page.text,
    scrollY: page.scrollY,
    interactions: (page.interactions || []).map(item => ({
      label: item.label,
      role: item.role,
      scope: item.scope,
      context: item.context,
      expanded: item.expanded,
      pressed: item.pressed,
      selected: item.selected,
      current: item.current,
      checked: item.checked,
    })),
  };
}

function verifyAction(action, page) {
  if (action.type === "fill_field") {
    const field = page.fields?.find(item => item.index === action.fieldIndex && item.label === action.fieldLabel);
    const verified = !!field && hasFieldValue(field, action.value);
    return {
      verified,
      message: verified
        ? `Verified: "${field.label}" now contains the requested value.`
        : `I couldn't verify that "${action.fieldLabel}" received the requested value.`,
      retryFill: !!field && !verified,
    };
  }
  if (action.type === "fill_form") {
    const failed = action.entries.filter(item => {
      const field = findField(page, item);
      if (field?.type === "combobox" && item.selected) {
        const shown = globalThis.doitMatch.normalize(field.currentValue);
        const chosen = globalThis.doitMatch.normalize(item.selected);
        return !shown || !chosen || !(shown === chosen || chosen.startsWith(shown + " ") || shown.startsWith(chosen + " "));
      }
      return !field || !hasFieldValue(field, item.value);
    });
    const filled = action.entries.length - failed.length;
    if (action.direct && filled === 1) {
      const [item] = action.entries;
      if (!item.selected && !["select", "radio"].includes(findField(page, item)?.type)) {
        return { verified: true, message: `Filled “${item.label}”.` };
      }
      return { verified: true, message: `Selected “${item.selected || item.shown}” for ${item.label}.` };
    }
    return {
      verified: !failed.length,
      message: `Filled ${filled} of ${action.entries.length} ${action.entries.length === 1 ? "field" : "fields"}.`
        + (failed.length ? ` Not confirmed: ${failed.map(item => item.label).join(", ")}.` : "")
        + (action.problems.length ? ` Left alone: ${action.problems.join("; ")}.` : ""),
    };
  }
  if (action.type === "search" && !action.submitted && action.before.url === page.url) {
    const field = page.fields?.find(item => item.index === action.fieldIndex && item.label === action.fieldLabel);
    const verified = field?.currentValue === action.value;
    return {
      verified,
      message: verified
        ? "Verified: the search term is in the search field; checking for its visible search control."
        : "I couldn't verify that the search term was entered.",
    };
  }
  if (action.type === "scroll") {
    return {
      message: page.scrollY !== action.before.scrollY
        ? "Verified: the page scrolled."
        : "The page did not move; it may already be at that scroll boundary.",
    };
  }

  const contentChanged = action.before.url !== page.url
    || action.before.title !== page.title
    || action.before.text !== page.text
    || JSON.stringify(action.before.interactions) !== JSON.stringify(snapshotPageState(page).interactions);
  if (action.type === "search") {
    return {
      verified: contentChanged,
      message: contentChanged
        ? "Verified: the search updated the page."
        : "The search was submitted, but the page hasn't visibly changed yet.",
    };
  }
  if (action.type === "submit_form") {
    return {
      verified: contentChanged,
      message: contentChanged
        ? "The page changed after the form was submitted."
        : "The form was submitted, but no visible confirmation appeared; I won't submit it again automatically.",
    };
  }
  if (action.type === "click_element") {
    const sameTarget = item => normalizeInteractionText(item.label) === normalizeInteractionText(action.label)
      && normalizeInteractionText(item.role) === normalizeInteractionText(action.role)
      && normalizeInteractionText(item.scope) === normalizeInteractionText(action.scope)
      && normalizeInteractionText(item.context) === normalizeInteractionText(action.context);
    const beforeTarget = action.before.interactions.find(sameTarget);
    const afterTarget = (page.interactions || []).find(sameTarget);
    if (beforeTarget && afterTarget
      && ["expanded", "pressed", "selected", "current", "checked"].some(key => beforeTarget[key] !== afterTarget[key])) {
      return { verified: true, message: `Verified: "${action.label}" changed its selected or expanded state.` };
    }
    const playing = (page.media || []).some(item => item.playing);
    const pauseControl = (page.interactions || []).some(item => /\b(pause|stop)\b/i.test(item.label)
      && normalizeInteractionText(item.scope) === normalizeInteractionText(action.scope));
    if (/\b(play|resume)\b/i.test(action.label)) {
      if (playing || pauseControl) return { verified: true, message: `Verified: "${action.label}" started playback.` };
      const playControl = (page.interactions || []).some(sameTarget);
      const mediaPaused = (page.media || []).length > 0 && (page.media || []).every(item => !item.playing);
      return {
        message: mediaPaused && playControl
          ? `Playback didn't start after clicking "${action.label}".`
          : `Clicked "${action.label}", but the page doesn't expose enough state to confirm playback.`,
        retryPlayback: mediaPaused && playControl,
      };
    }
    return {
      verified: contentChanged,
      message: contentChanged
        ? `Verified: the page changed after clicking "${action.label}".`
        : `Clicked "${action.label}", but I couldn't verify a visible change.`,
    };
  }
  return { message: "The action completed; I checked the updated page." };
}

async function inspectTaskPage(action) {
  const run = activeRun;
  const wait = ms => Promise.race([new Promise(resolve => setTimeout(resolve, ms)), run.interrupted]);
  const capture = async (early = false) => {
    let tab = await getTaskTab();
    if (early && (tab.status === "loading" || tab.pendingUrl)) return null;
    // Never use a previous document as verification while a navigation is pending.
    for (let i = 0; tab.pendingUrl && i < 20; i++) {
      await wait(100);
      tab = await getTaskTab();
    }
    if (tab.pendingUrl) throw new Error("The page is still navigating. Wait for it to finish and try again.");
    if (run.stopped) throw new Error("Task stopped.");
    const result = await Promise.race([
      sendMessage({ type: "DOIT_CAPTURE_PAGE", tabId: activeTabId, trackInput: true }),
      run.interrupted,
    ]);
    if (run.stopped) throw new Error("Task stopped.");
    const { page } = result;
    if (page && result.userInput) page.userInput = result.userInput;
    checkTaskOrigin(page?.url);
    return { page, verification: action && page.text ? verifyAction(action, page) : null };
  };

  // Results often load after the address changes. Wait until the page stops growing.
  const settle = async result => {
    const search = action.type === "search";
    if (!search && action.kind !== "same-site-link") return result;
    const contents = page => `${page.interactions?.length} ${Math.round(page.text.length / 200)}`;
    const size = page => `${page.url} ${contents(page)}`;
    // Results that have not appeared at all get longer than results still growing.
    const needed = page => !search ? 2 : contents(page) === contents(action.before) ? 7 : 3;
    let stable = 0;
    for (let i = 0; i < 14 && stable < needed(result.page); i++) {
      await wait(450);
      const next = await capture(true);
      if (!next?.page.text) {
        stable = 0;
        continue;
      }
      stable = size(next.page) === size(result.page) ? stable + 1 : 0;
      result = next;
    }
    return result;
  };

  // The scroll handler already awaits the end of the animation.
  if (!action || action.type === "scroll") return capture();

  // A fast update needs only one snapshot. Give delayed renders the original
  // grace period before reporting failure or retrying an action.
  const fill = ["fill_field", "fill_form"].includes(action.type);
  const firstCheck = fill ? 80 : 180;
  const gracePeriod = fill ? 350 : action.retryCount ? 900 : 800;
  await wait(firstCheck);
  const early = await capture(true);
  if (early?.verification?.verified) return settle(early);
  await wait(gracePeriod - firstCheck);
  return settle(await capture());
}

// Only generic states cross this port. The page never receives the prompt or model reply.
function pageStatus(run, name) {
  if (!chrome.tabs.connect || run.stopped) return;
  const port = chrome.tabs.connect(activeTabId, { name, frameId: 0 });
  port.onMessage.addListener(message => {
    if (message === "stop" && activeRun === run) stopTask();
  });
  port.onDisconnect.addListener(() => {
    // Navigation can remove the receiving document during a model request.
    void chrome.runtime.lastError;
  });
  return port;
}

function requestsSubmission(task) {
  // Treat a model proposal as a suggestion. A mention in a field value or
  // a question about a Submit button isn't a command to send a form.
  const request = task.replace(/"[^"]*"|“[^”]*”/g, " ").replace(/\s+/g, " ").trim();
  if (/\b(?:don['’]?t|do not|never|without|avoid|not yet|before|unless|until|only if)\b/i.test(request)) return false;
  return /(?:^|\b(?:and|then|also) |[,.!] )(?:please )?(?:(?:can|could|would|will) you )?(?:please )?(?:submit|send|post|publish|book|apply|finish)\b/i.test(request);
}

async function reviewSubmission(run) {
  const port = pageStatus(run, "doit-review");
  let remaining = SUBMIT_REVIEW_TIME / 1000;
  const tick = () => {
    if (run.stopped || remaining < 1) return;
    setStatus(`Submitting in ${remaining} ${remaining === 1 ? "second" : "seconds"}. Press Stop to cancel.`);
    try { port?.postMessage(remaining); } catch { /* The document closed. */ }
    remaining -= 1;
  };
  tick();
  const timer = port && setInterval(tick, 1000);
  try {
    await Promise.race([new Promise(resolve => setTimeout(resolve, SUBMIT_REVIEW_TIME)), run.interrupted]);
  } finally {
    if (timer) clearInterval(timer);
    port?.disconnect();
  }
  if (run.stopped) return false;
  if (await waitForUser(run)) {
    await addChatMessage("assistant", "You used the page during review. I stopped before submitting. Check the form and ask again when ready.");
    setStatus("");
    return false;
  }
  return !run.stopped;
}

async function stopTask() {
  await interruptTask("");
}

async function interruptTask(nextTask) {
  const run = activeRun;
  hideProposal();
  if (!run) return;
  run.nextTask = nextTask;
  if (!run.stopped) {
    run.stopped = true;
    setStatus("Stopping…");
    run.interrupt();
    // The worker may already have closed the channel. The local guard still
    // prevents any further proposals from this run from reaching the page.
    run.abort = sendMessage({ type: "DOIT_STOP_TASK", runId: run.id }).catch(() => {});
  }
  await run.done;
}

// `request` is set for speech and buttons. Otherwise the draft is sent.
async function runTask(request) {
  if (isListening && request === undefined) {
    speechRecognition?.stop();
    return;
  }
  const submittedTask = (request ?? taskInput.value).trim();
  if (activeRun && !submittedTask) return;
  if (STOP_PHRASE.test(submittedTask)) {
    taskInput.value = "";
    if (activeRun) await stopTask();
    else setStatus("Stopped.");
    return;
  }
  const task = submittedTask || taskState.task;
  if (!task) {
    setStatus("Describe what you want to find first.");
    taskInput.focus();
    return;
  }
  if (!pageConsent.checked) {
    setStatus("Page content access is off. Turn it back on in Settings to continue.");
    return;
  }

  taskInput.value = "";
  if (activeRun) return interruptTask(submittedTask);
  const resume = !!taskState.paused
    && (!submittedTask || submittedTask === taskState.task || CONTINUE_PHRASE.test(submittedTask));
  return startTask(resume ? taskState.task : task, null, resume);
}

function startTask(task, initialTab = null, resume = false) {
  taskConnectionId = activeConnectionId;
  return startRun(initialTab, run => executeTask(run, task, resume));
}

// Follow-ups such as "open the second one instead" need the earlier request.
function rememberRequest() {
  if (!taskState.task) return [];
  const results = (taskState.steps || []).slice(-3).map(item => item.result).join(" ");
  return [...(taskState.earlier || []), {
    request: taskState.task.slice(0, 500),
    outcome: `${taskState.interrupted ? "Interrupted by the user. " : ""}${results}`.slice(0, 800),
  }].slice(-MAX_EARLIER_REQUESTS);
}

async function pauseTask() {
  taskState.paused = true;
  await addChatMessage("assistant", `Paused after ${MAX_AUTO_ACTIONS} automatic actions. Choose Continue, or say “continue”, to keep going.`);
  setStatus("Paused after several automatic actions.");
}

// Returns true if the page must be inspected again because the user was using it.
async function waitForUser(run) {
  if (!currentPage.userInput) return false;
  const read = () => Promise.race([
    sendMessage({ type: "DOIT_USER_INPUT", tabId: activeTabId }),
    run.interrupted,
  ]);
  let input = await read();
  while (!run.stopped && input.idle < USER_IDLE_TIME) {
    setStatus("You’re using the page. I’ll continue when you pause.");
    await Promise.race([new Promise(resolve => setTimeout(resolve, 300)), run.interrupted]);
    await getTaskTab();
    input = await read();
  }
  return !run.stopped && input.key !== currentPage.userInput;
}

function startRun(initialTab, execute) {
  const run = { id: crypto.randomUUID(), tab: initialTab, stopped: false };
  run.interrupted = new Promise(resolve => { run.interrupt = resolve; });
  activeRun = run;
  isTaskRunning = true;
  micButton.disabled = true;
  hideProposal();
  if (typeof updateControls === "function") updateControls();
  run.done = execute(run).finally(async () => {
    if (run.stopped) {
      await run.abort;
      hideProposal();
      setStatus("Task stopped.");
    }
    activeRun = null;
    taskState.interrupted = run.stopped;
    if (run.nextTask) return startTask(run.nextTask, run.tab);
    isTaskRunning = false;
    micButton.disabled = false;
    if (typeof updateControls === "function") updateControls();
  });
  return run.done;
}

async function executeTask(run, task, resume) {
  try {
    const guideMode = document.getElementById("guideMode")?.getAttribute?.("aria-pressed") === "true";
    let tabError;
    try {
      if (!run.tab) run.tab = await getActiveTab();
    } catch (error) {
      tabError = error;
    }
    const origin = run.tab && new URL(run.tab.url).origin;
    const samePage = !!run.tab && taskState.tabId === run.tab.id && taskState.origin === origin;
    if (resume && !samePage) throw tabError || new Error("Return to the page where this task paused, then continue.");
    if (resume) {
      taskState.paused = false;
      await addChatMessage("user", "Continue");
    } else {
      // Keep one conversation per tab and site. Never carry it to another site.
      taskState = {
        id: samePage && taskState.id ? taskState.id : crypto.randomUUID(),
        createdAt: samePage && taskState.createdAt || new Date().toISOString(),
        task,
        steps: [],
        visited: samePage ? taskState.visited : [],
        chat: samePage ? taskState.chat : [],
        earlier: samePage ? rememberRequest() : [],
        usage: { requests: 0, reported: 0, input: 0, output: 0 },
      };
      renderChat();
      renderSources();
      await addChatMessage("user", task);
    }
    if (tabError) throw tabError;
    if (run.stopped && !run.nextTask) return;
    setStatus("Checking access to the current site...");
    if (run.stopped) return;
    activeTabId = run.tab.id;
    taskState.tabId = activeTabId;
    taskOrigin = origin;
    taskState.origin = origin;
    const allowed = await requestSiteAccess(run.tab.url);
    if (run.stopped) return;
    if (!allowed) throw new Error("Site access was not granted.");

    // Plain scrolling needs no model, so it responds at once.
    const direction = !guideMode && !resume && scrollDirection(task);
    if (direction) {
      setStatus(`Scrolling ${direction}...`);
      const { moved } = await sendTaskMessage({ type: "DOIT_SCROLL", tabId: activeTabId, direction });
      const result = moved === false ? `The page can’t scroll further ${direction}.` : `Scrolled ${direction}.`;
      taskState.steps.push({ url: run.tab.url, title: run.tab.title, result });
      await addChatMessage("assistant", result);
      setStatus("");
      return;
    }

    const seenActions = new Set();
    const completedSearches = new Map();
    let autoActionCount = 0;
    let targetCorrectionCount = 0;
    let fieldCorrectionCount = 0;
    let malformedSearchRetryCount = 0;
    let malformedClickRetryCount = 0;
    let takeoverCount = 0;
    let searchHintGiven = false;
    let searchOpenHintGiven = false;
    let resultHintGiven = false;
    let filledFields = false;
    let invalidSubmitCount = 0;
    let pendingVerification = null;
    const rejectMismatchedField = async message => {
      taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: message });
      taskState.steps = taskState.steps.slice(-8);
      if (fieldCorrectionCount < 1) {
        fieldCorrectionCount += 1;
        await addChatMessage("assistant", `${message} I'll re-check for a matching field.`);
        return true;
      }
      await addChatMessage("assistant", message);
      setStatus("The requested field could not be identified safely.");
      return false;
    };
    while (!run.stopped) {
      setStatus("Inspecting the current page...");
      const { page, verification } = await inspectTaskPage(pendingVerification);
      if (run.stopped) return;
      currentPage = page;
      if (!currentPage?.text) throw new Error("No readable page text was found.");

      if (!taskState.visited.some(item => item.url === currentPage.url)) {
        taskState.visited.push({ url: currentPage.url, title: currentPage.title });
        renderSources();
        if (!pendingVerification) await chrome.storage.session.set({ doitTask: taskState });
      }

      if (pendingVerification) {
        if (verification.retryFill) {
          const field = currentPage.fields?.find(item => item.index === pendingVerification.fieldIndex
            && item.label === pendingVerification.fieldLabel);
          const form = field && currentPage.forms?.find(item => item.index === field.formIndex);
          if (pendingVerification.retryCount < 1
            && field?.autoFill
            && form?.submittable
            && autoActionCount < MAX_AUTO_ACTIONS) {
            await addChatMessage("assistant", `${verification.message} Retrying the field once.`);
            pendingVerification = {
              ...pendingVerification,
              before: snapshotPageState(currentPage),
              retryCount: 1,
            };
            autoActionCount += 1;
            await sendTaskMessage({
              type: "DOIT_FILL_FIELD",
              tabId: activeTabId,
              fieldIndex: field.index,
              fieldLabel: field.label,
              value: pendingVerification.value,
            });
            await addChatMessage("assistant", `Retried filling "${field.label}". Checking it again...`);
            continue;
          }
          if (pendingVerification.retryCount >= 1) {
            const message = `I still couldn't verify the value in "${pendingVerification.fieldLabel}" after one retry.`;
            taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: message });
            taskState.steps = taskState.steps.slice(-8);
            await addChatMessage("assistant", message);
            setStatus("The field value could not be verified after one retry.");
            return;
          }
        }
        if (verification.retryPlayback) {
          const playControl = currentPage.interactions?.find(item =>
            normalizeInteractionText(item.label) === normalizeInteractionText(pendingVerification.label)
            && normalizeInteractionText(item.role) === normalizeInteractionText(pendingVerification.role)
            && normalizeInteractionText(item.scope) === normalizeInteractionText(pendingVerification.scope)
            && normalizeInteractionText(item.context) === normalizeInteractionText(pendingVerification.context));
          if (pendingVerification.retryCount < 1 && playControl && autoActionCount < MAX_AUTO_ACTIONS) {
            await addChatMessage("assistant", `${verification.message} Retrying the Play control once.`);
            taskState.steps.push({
              url: currentPage.url,
              title: currentPage.title,
              result: "Playback was not detected; retrying the listed Play control once.",
            });
            pendingVerification = {
              ...pendingVerification,
              before: snapshotPageState(currentPage),
              label: playControl.label,
              kind: playControl.kind,
              href: playControl.href,
              role: playControl.role,
              scope: playControl.scope,
              context: playControl.context,
              retryCount: 1,
            };
            autoActionCount += 1;
            await sendTaskMessage({
              type: "DOIT_CLICK_ELEMENT",
              tabId: activeTabId,
              label: playControl.label,
              kind: playControl.kind,
              href: playControl.href,
              role: playControl.role,
              scope: playControl.scope,
              context: playControl.context,
            });
            await addChatMessage("assistant", `Retried "${playControl.label}". Checking playback again...`);
            continue;
          }
          if (pendingVerification.retryCount >= 1) {
            const message = "Playback still isn't detected after one retry. Check the site's player or choose another listed result.";
            taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: message });
            taskState.steps = taskState.steps.slice(-8);
            await addChatMessage("assistant", message);
            setStatus("Playback could not be verified after one retry.");
            return;
          }
        }
        taskState.steps.push({
          url: currentPage.url,
          title: currentPage.title,
          result: `Action verification: ${verification.message}`,
        });
        taskState.steps = taskState.steps.slice(-8);
        await addChatMessage("assistant", verification.message);
        if (pendingVerification.direct) {
          setStatus("");
          return;
        }
        pendingVerification = null;
      }

      const direct = !resume && !autoActionCount && !targetCorrectionCount && !fieldCorrectionCount
        ? localStep(task, currentPage, guideMode) : null;
      setStatus(direct ? "Checking the match…" : "Thinking", !direct);
      let result;
      const progress = !direct ? pageStatus(run, "doit-thinking") : null;
      const usage = taskState.usage ??= { requests: 0, reported: 0, input: 0, output: 0 };
      if (!direct) usage.requests += 1;
      try {
        result = direct ? { proposal: direct } : await sendTaskMessage({
          type: "DOIT_ASK_MODEL",
          guideMode,
          connectionId: taskConnectionId,
          task,
          page: currentPage,
          history: taskState.steps,
          earlier: taskState.earlier,
        });
        if (result.usage) {
          usage.reported += 1;
          usage.input += result.usage.input;
          usage.output += result.usage.output;
        }
      } catch (error) {
        if (run.stopped) return;
        const incompleteSearch = /incomplete search action/i.test(error.message || "");
        const incompleteClick = /incomplete click action/i.test(error.message || "");
        const canRetryMalformedAction = incompleteSearch
          ? malformedSearchRetryCount < 1
          : incompleteClick && malformedClickRetryCount < 1;
        if (!guideMode && canRetryMalformedAction) {
          if (incompleteSearch) malformedSearchRetryCount += 1;
          else malformedClickRetryCount += 1;
          taskState.steps.push({
            url: currentPage.url,
            title: currentPage.title,
            result: incompleteSearch
              ? "Correction: the previous search proposal lacked a valid searchable field and query. Answer directly if the visible page already contains the information."
              : "Correction: the previous click proposal lacked exact target details. Return the exact accessible name, role, and scope from the listed interactions, or answer if no unique target is available.",
          });
          taskState.steps = taskState.steps.slice(-8);
          await addChatMessage("assistant", incompleteSearch
            ? "The model returned an incomplete search step. I'll re-check the page and ask once more."
            : "The model returned an incomplete click target. I'll re-check the listed controls and ask once more.");
          continue;
        }
        throw error;
      } finally {
        progress?.disconnect();
      }
      if (run.stopped) return;
      let proposal = result.proposal;
      if (guideMode && !["answer", "click_element"].includes(proposal.type)) {
        throw new Error("Guide me can only explain a step or highlight a control. No action was taken.");
      }
      if (proposal.type !== "answer" && await waitForUser(run)) {
        // The page may have changed under this proposal, so discard it.
        takeoverCount += 1;
        if (takeoverCount > 3) {
          taskState.paused = true;
          await addChatMessage("assistant", "You’re using this page, so I paused. Choose Continue when you want me to carry on.");
          setStatus("Paused while you use the page.");
          return;
        }
        taskState.steps.push({
          url: currentPage.url,
          title: currentPage.title,
          result: "The user used the page while this step was being chosen. Nothing was done. Check the page again.",
        });
        taskState.steps = taskState.steps.slice(-8);
        continue;
      }
      if (run.stopped) return;
      taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: proposal.type === "answer" ? proposal.answer : proposal.reason });
      taskState.steps = taskState.steps.slice(-8);

      if (proposal.type === "answer" && !guideMode) {
        // Do not hand the user a step that doit can take itself.
        const gaveUp = proposal.outcome === "blocked"
          || (!proposal.outcome && FIND_OR_OPEN.test(task) && GAVE_UP.test(proposal.answer));
        const searchField = currentPage.fields?.find(item => item.searchable);
        // Many sites keep the search box behind a button.
        const searchControl = !searchField && currentPage.interactions?.find(item =>
          item.kind === "control" && !item.review && /\bsearch\b/i.test(item.label) && !/\b(?:voice|image|skip)\b/i.test(item.label));
        let hint = "";
        if (gaveUp && !completedSearches.size && searchField && !searchHintGiven && !isCommentIntent(task)) {
          searchHintGiven = true;
          hint = `The task is not finished and you have not searched yet. If it needs an item that is not on this page, use the search action with fieldIndex ${searchField.index} and only the item's name as the query. If a search cannot help, answer again.`;
          setStatus("Not on this page. Trying another way...");
        } else if (gaveUp && !completedSearches.size && searchControl && !searchOpenHintGiven && !isCommentIntent(task)) {
          searchOpenHintGiven = true;
          hint = `The task is not finished and you have not searched yet. If it needs an item that is not on this page, click the listed control "${searchControl.label}" (role ${searchControl.role}) to open the search box, then search. If a search cannot help, answer again.`;
          setStatus("Not on this page. Opening search...");
        } else if (gaveUp && completedSearches.size && !resultHintGiven) {
          resultHintGiven = true;
          hint = "The search ran. Check the listed links again for the closest plausible name, allowing for spelling differences, and open it. Scroll down if results may be lower. If nothing is plausible, answer again.";
          setStatus("Checking the results again...");
          await Promise.race([new Promise(resolve => setTimeout(resolve, 1500)), run.interrupted]);
          if (run.stopped) return;
        }
        if (hint) {
          taskState.steps[taskState.steps.length - 1] = { url: currentPage.url, title: currentPage.title, result: hint };
          continue;
        }
      }

      if (proposal.type === "answer") {
        await addChatMessage("assistant", proposal.answer);
        setStatus("");
        return;
      }

      if (["search", "fill_field"].includes(proposal.type)
        && currentPage.fields?.some(field => field.index === proposal.fieldIndex && field.type === "combobox")) {
        proposal = { type: "fill_form", fields: [{ fieldIndex: proposal.fieldIndex, value: proposal.value }], reason: proposal.reason };
      }
      if (proposal.type === "search") {
        if (isCommentIntent(task)) {
          const retry = await rejectMismatchedField("This is a comment request, so I won't use the page search field.");
          if (retry) continue;
          return;
        }
        const field = currentPage.fields?.find(item => item.index === proposal.fieldIndex);
        const form = field && field.formIndex >= 0
          ? currentPage.forms?.find(item => item.index === field.formIndex)
          : null;
        const validSearch = field?.searchable
          && (field.formIndex < 0
            ? !form
            : form?.searchable && form.submittable && form.fields.includes(field.index));
        if (!validSearch) {
          throw new Error("The selected search field is no longer available. No search was submitted.");
        }
        const signature = `${currentPage.url}:search:${field.index}:${proposal.value}`;
        if (seenActions.has(signature)) {
          const searchControls = field.formIndex < 0 && field.currentValue?.trim() === proposal.value.trim()
            ? currentPage.interactions?.filter(item => /\b(search|find|lookup)\b/i.test(item.label)
              || item.label.trim().toLowerCase() === "go") || []
            : [];
          const searchControl = searchControls.length === 1 ? searchControls[0] : null;
          if (searchControl) {
            const clickSignature = `${currentPage.url}:click:${searchControl.role}:${searchControl.scope}:${searchControl.context}:${searchControl.label}`;
            if (!seenActions.has(clickSignature) && autoActionCount < MAX_AUTO_ACTIONS) {
              seenActions.add(clickSignature);
              autoActionCount += 1;
              setStatus(`Moving the pointer to ${searchControl.label}...`);
              await addChatMessage("assistant", `The search term is already filled. Clicking "${searchControl.label}" to run the search.`);
              await sendTaskMessage({
                type: "DOIT_CLICK_ELEMENT",
                tabId: activeTabId,
                label: searchControl.label,
                kind: searchControl.kind,
                href: searchControl.href,
                role: searchControl.role,
                scope: searchControl.scope,
                context: searchControl.context,
              });
              completedSearches.set(signature, true);
              pendingVerification = {
                type: "click_element",
                label: searchControl.label,
                kind: searchControl.kind,
                href: searchControl.href,
                role: searchControl.role,
                scope: searchControl.scope,
                context: searchControl.context,
                before: snapshotPageState(currentPage),
                retryCount: 0,
              };
              await addChatMessage("assistant", "Search control clicked. Checking the results...");
              continue;
            }
          }
          const wasSubmitted = completedSearches.get(signature);
          await addChatMessage("assistant", wasSubmitted
            ? `I already submitted the search for "${proposal.value}" and did not send it again. The page has not shown a new result yet.`
            : `The search term "${proposal.value}" is filled, but I could not find a visible search control to submit it.`);
          setStatus(wasSubmitted ? "Search already submitted; no duplicate was sent." : "Search term filled; no visible search control was available.");
          return;
        }
        if (autoActionCount >= MAX_AUTO_ACTIONS) {
          await pauseTask();
          return;
        }
        seenActions.add(signature);
        autoActionCount += 1;
        setStatus(`Searching for "${proposal.value}"...`);
        await addChatMessage("assistant", `Searching for "${proposal.value}". ${proposal.reason}`);
        const searchResult = await sendTaskMessage({
          type: "DOIT_SEARCH",
          tabId: activeTabId,
          fieldIndex: field.index,
          fieldLabel: field.label,
          formIndex: form?.index ?? -1,
          formAction: form?.action ?? "",
          value: proposal.value,
        });
        completedSearches.set(signature, searchResult.submitted);
        pendingVerification = {
          type: "search",
          direct: !!direct && searchResult.submitted,
          fieldIndex: field.index,
          fieldLabel: field.label,
          value: proposal.value,
          submitted: searchResult.submitted,
          before: snapshotPageState(currentPage),
        };
        await addChatMessage("assistant", searchResult.submitted
          ? "Search submitted. Checking the results..."
          : "Search field filled. Checking for a search control...");
        continue;
      }

      if (proposal.type === "fill_field") {
        const field = currentPage.fields?.find(item => item.index === proposal.fieldIndex);
        if (field) {
          const value = resolveFieldValue(field, proposal.value);
          if (value !== null) proposal = { ...proposal, value };
          // A loose field is part of what the user asked for only if they asked to fill something in.
          if (field.userOnly || (!field.autoFill && FILL_REQUEST.test(task) && (!isCommentIntent(task) || isCommentField(field)))) {
            proposal = { type: "fill_form", fields: [{ fieldIndex: field.index, value: proposal.value }], reason: proposal.reason };
          }
        }
      }

      if (proposal.type === "fill_form") {
        const entries = [];
        const problems = [];
        for (const { fieldIndex, value } of proposal.fields) {
          const field = currentPage.fields?.find(item => item.index === fieldIndex);
          if (!field) continue;
          const resolved = resolveFieldValue(field, value);
          if (field.userOnly) problems.push(`“${field.label}” needs you to tick it`);
          else if (field.searchable) problems.push(`“${field.label}” is a search box`);
          else if (resolved === null) problems.push(`“${field.label}” has no option “${value.slice(0, 60)}”`);
          else {
            const shown = field.options?.find(option => option.value === resolved)?.label
              ?? (field.type === "checkbox" ? resolved === "true" ? "Yes" : "No" : resolved);
            entries.push({ fieldIndex, label: field.label, value: resolved, shown, autoFill: field.autoFill, comment: isCommentField(field) });
          }
        }
        if (!entries.length || (isCommentIntent(task) && !entries.some(item => item.comment))) {
          const retry = await rejectMismatchedField(problems.length
            ? `I didn’t fill anything: ${problems.join("; ")}.` : "I couldn’t match those details to fields on this page.");
          if (retry) continue;
          return;
        }
        if (!direct && !entries.every(item => item.autoFill) && !FILL_REQUEST.test(task)) {
          proposal = { ...proposal, entries };
        } else {
          const signature = `${currentPage.url}:form:${JSON.stringify(entries.map(item => [item.label, item.value]))}`;
          if (seenActions.has(signature)) {
            await addChatMessage("assistant", "I already filled in these details and won’t repeat it. Check the form before you continue.");
            setStatus("The details were already entered.");
            return;
          }
          if (autoActionCount >= MAX_AUTO_ACTIONS) {
            await pauseTask();
            return;
          }
          seenActions.add(signature);
          autoActionCount += 1;
          filledFields = true;
          setStatus(`Filling in ${entries.length} ${entries.length === 1 ? "field" : "fields"}...`);
          const response = await sendTaskMessage({
            type: "DOIT_FILL_FORM",
            tabId: activeTabId,
            fields: entries.map(({ fieldIndex, label, value }) => ({ fieldIndex, label, value })),
          });
          for (const [index, result] of (response.results || []).entries()) {
            if (result.selected) entries[index].selected = result.selected;
            if (result.error) problems.push(`${result.label} — ${result.error}`);
          }
          if (response.results?.some(item => item.error)) {
            await addChatMessage("assistant", problems.join("\n"));
            setStatus("");
            return;
          }
          pendingVerification = { type: "fill_form", entries, problems, direct: !!direct, before: snapshotPageState(currentPage) };
          continue;
        }
      }

      if (proposal.type === "fill_field") {
        const field = currentPage.fields?.find(item => item.index === proposal.fieldIndex);
        if (isCommentIntent(task) && !isCommentField(field)) {
          const retry = await rejectMismatchedField(
            `The selected field "${field?.label || "unknown"}" is not clearly a comment or reply field. I did not fill it.`,
          );
          if (retry) continue;
          return;
        }
        const form = field && field.formIndex >= 0
          ? currentPage.forms?.find(item => item.index === field.formIndex)
          : null;
        if (field && field.autoFill && form?.submittable && form.fields.includes(field.index)) {
          if (field.type === "select" && !field.options.some(option => option.value === proposal.value)) {
            throw new Error("The model selected an option that is not available in that field.");
          }
          const signature = `${currentPage.url}:fill:${field.index}:${proposal.value}`;
          if (seenActions.has(signature)) {
            const message = `I already filled "${field.label}" with that value and won't repeat the fill.`;
            await addChatMessage("assistant", message);
            setStatus("The field value was already entered.");
            return;
          }
          if (autoActionCount >= MAX_AUTO_ACTIONS) {
            await pauseTask();
            return;
          }
          seenActions.add(signature);
          autoActionCount += 1;
          filledFields = true;
          setStatus(`Filling "${field.label}"...`);
          await addChatMessage("assistant", `Filling "${field.label}". ${proposal.reason}`);
          await sendTaskMessage({
            type: "DOIT_FILL_FIELD",
            tabId: activeTabId,
            fieldIndex: field.index,
            fieldLabel: field.label,
            value: proposal.value,
          });
          pendingVerification = {
            type: "fill_field",
            fieldIndex: field.index,
            fieldLabel: field.label,
            value: proposal.value,
            before: snapshotPageState(currentPage),
            retryCount: 0,
          };
          await addChatMessage("assistant", `Filled "${field.label}". Checking the updated page...`);
          continue;
        }
      }

      if (proposal.type === "submit_form") {
        if (!requestsSubmission(task)) {
          await addChatMessage("assistant", "I left the form unsubmitted. Review it and say “Submit this form” when ready.");
          setStatus("");
          return;
        }
        const form = currentPage.forms?.find(item => item.index === proposal.formIndex);
        if (!form?.submittable) throw new Error("The selected form is not available for safe same-site submission.");
        const commentField = isCommentIntent(task)
          ? currentPage.fields?.find(field => field.formIndex === form.index && isCommentField(field))
          : null;
        if (isCommentIntent(task) && (!commentField || !commentField.currentValue?.trim())) {
          const retry = await rejectMismatchedField("The selected form has no clearly identified comment field containing text. I did not submit it.");
          if (retry) continue;
          return;
        }
        const signature = `${currentPage.url}:submit:${form.index}:${form.action}`;
        if (seenActions.has(signature)) {
          const message = "I already submitted this form and won't submit it again automatically.";
          await addChatMessage("assistant", message);
          setStatus("Form already submitted; no duplicate was sent.");
          return;
        }
        if (autoActionCount >= MAX_AUTO_ACTIONS) {
          await pauseTask();
          return;
        }
        seenActions.add(signature);
        autoActionCount += 1;
        if (!await reviewSubmission(run)) return;
        setStatus("Submitting the requested same-site form...");
        await addChatMessage("assistant", `Submitting the form. ${proposal.reason}`);
        const submission = await sendTaskMessage({
          type: "DOIT_SUBMIT_FORM",
          tabId: activeTabId,
          formIndex: form.index,
          formAction: form.action,
          formMethod: form.method,
        });
        if (submission.invalid?.length) {
          // Nothing was sent, so the corrected form may be submitted later.
          seenActions.delete(signature);
          const message = `The form was not submitted. It still needs: ${submission.invalid.join("; ")}`;
          taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: message });
          taskState.steps = taskState.steps.slice(-8);
          await addChatMessage("assistant", message);
          invalidSubmitCount += 1;
          if (invalidSubmitCount < 3) continue;
          setStatus("The form still needs details from you.");
          return;
        }
        pendingVerification = {
          type: "submit_form",
          before: snapshotPageState(currentPage),
        };
        await addChatMessage("assistant", "Form submitted. Checking the updated page...");
        continue;
      }

      if (proposal.type === "click_element") {
        const resolution = resolveClickTarget(proposal, currentPage);
        const control = resolution.control;
        const unsafeCategoryTarget = control
          && isCategoryNavigationIntent(task)
          && !isSafeCategoryTarget(control);
        if (!control || unsafeCategoryTarget) {
          const message = unsafeCategoryTarget
            ? `I found "${control.label}", but it is not a category or folder navigation control. I did not click it.`
            : resolution.matchCount > 1
              ? `I found ${resolution.matchCount} matching controls for "${proposal.targetName || proposal.reason}". I did not click because the target is ambiguous.`
              : `I couldn't find a unique visible control matching "${proposal.targetName || proposal.reason}". I did not click.`;
          taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: message });
          taskState.steps = taskState.steps.slice(-8);
          if (!guideMode && targetCorrectionCount < 1) {
            targetCorrectionCount += 1;
            await addChatMessage("assistant", `${message} I'll re-check the page and try to identify the right control.`);
            continue;
          }
          await addChatMessage("assistant", message);
          setStatus("No safe, unique target was available; nothing was clicked.");
          return;
        }
        const target = {
          label: control.label,
          kind: control.kind,
          href: control.href,
          role: control.role,
          scope: control.scope,
          context: control.context,
        };
        if (guideMode) {
          await sendTaskMessage({ type: "DOIT_POINT_ELEMENT", tabId: activeTabId, ...target, note: proposal.reason });
          await addChatMessage("assistant", `I highlighted “${control.label}”. ${proposal.reason}`);
          setStatus("Highlight lasts 10 seconds. Click or press Esc on the page to dismiss.");
          return;
        }
        if (control.review || (filledFields && POST_LABEL.test(control.label))) {
          showProposal({ type: "click_element", target, reason: proposal.reason }, currentPage);
          await addChatMessage("assistant", `Ready to press “${control.label}”. Check the page, then approve it.`);
          setStatus(`Waiting for your OK to press “${control.label}”.`);
          return;
        }
        const signature = `${currentPage.url}:click:${control.role}:${control.scope}:${control.context}:${control.label}`;
        if (seenActions.has(signature)) {
          const message = `I already tried "${control.label}" and checked the page. I won't repeat the click automatically.`;
          await addChatMessage("assistant", message);
          setStatus("The control was already tried.");
          return;
        }
        if (autoActionCount >= MAX_AUTO_ACTIONS) {
          await pauseTask();
          return;
        }
        seenActions.add(signature);
        autoActionCount += 1;
        setStatus(`Moving the pointer to ${control.label}...`);
        await addChatMessage("assistant", `Clicking "${control.label}". ${proposal.reason}`);
        await sendTaskMessage({ type: "DOIT_CLICK_ELEMENT", tabId: activeTabId, ...target });
        pendingVerification = {
          type: "click_element",
          direct: !!direct,
          ...target,
          categoryNavigation: isCategoryNavigationIntent(task),
          before: snapshotPageState(currentPage),
          retryCount: 0,
        };
        await addChatMessage("assistant", `Clicked "${control.label}". Checking the updated page...`);
        continue;
      }

      if (proposal.type === "scroll") {
        const signature = `${currentPage.url}:scroll:${proposal.direction}:${currentPage.scrollY}`;
        if (seenActions.has(signature)) {
          const message = `I already tried scrolling ${proposal.direction}; the page did not move further.`;
          await addChatMessage("assistant", message);
          setStatus("The page is already at that scroll position.");
          return;
        }
        if (autoActionCount >= MAX_AUTO_ACTIONS) {
          await pauseTask();
          return;
        }
        seenActions.add(signature);
        autoActionCount += 1;
        setStatus(`Moving the pointer and scrolling ${proposal.direction}...`);
        await addChatMessage("assistant", `Scrolling ${proposal.direction}. ${proposal.reason}`);
        await sendTaskMessage({ type: "DOIT_SCROLL", tabId: activeTabId, direction: proposal.direction });
        pendingVerification = {
          type: "scroll",
          before: snapshotPageState(currentPage),
        };
        await addChatMessage("assistant", "Scrolled. Checking the updated page...");
        continue;
      }

      showProposal(proposal, currentPage);
      if (!proposalSection.hidden) {
        await addChatMessage("assistant", `Suggested next step: ${proposal.reason}`);
      } else {
        await persistTaskState();
      }
      setStatus(proposalSection.hidden ? "No safe next step was available." : "Review this step before I continue.");
      return;
    }
  } catch (error) {
    if (run.stopped) return;
    const message = error.message || "Could not complete the research step.";
    setStatus(message);
    await addChatMessage("assistant", message, true);
  }
}

async function approveStep() {
  if (activeRun || !pendingProposal || !activeTabId) return;
  if (document.getElementById("guideMode")?.getAttribute?.("aria-pressed") === "true") {
    hideProposal();
    return;
  }
  const proposal = pendingProposal;
  const tab = { id: activeTabId, url: currentPage.url };
  await startRun(tab, run => executeApprovedStep(run, proposal));
}

async function finishApproval(result) {
  taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: `The user approved this step. ${result}` });
  taskState.steps = taskState.steps.slice(-8);
  taskState.paused = true;
  await addChatMessage("assistant", result);
  setStatus("Done. Choose Continue if there is more to do.");
}

async function executeApprovedStep(run, proposal) {
  approveButton.disabled = true;
  try {
    if (proposal.type === "fill_field") {
      await sendTaskMessage({
        type: "DOIT_FILL_FIELD",
        tabId: activeTabId,
        fieldIndex: proposal.fieldIndex,
        fieldLabel: proposal.fieldLabel,
        value: proposal.value,
      });
      await addChatMessage("assistant", `Filled the approved field: ${proposal.fieldLabel}`);
      setStatus("Filled the approved field. Review the page before continuing.");
    } else if (proposal.type === "fill_form") {
      const { results } = await sendTaskMessage({
        type: "DOIT_FILL_FORM",
        tabId: activeTabId,
        fields: proposal.entries.map(({ fieldIndex, label, value }) => ({ fieldIndex, label, value })),
      });
      const failed = results.filter(item => item.error).map(item => item.label);
      await finishApproval(`Filled ${results.length - failed.length} of ${results.length} fields.${failed.length ? ` Not filled: ${failed.join(", ")}.` : ""}`);
    } else if (proposal.type === "click_element") {
      await sendTaskMessage({ type: "DOIT_CLICK_ELEMENT", tabId: activeTabId, ...proposal.target, approved: true });
      await finishApproval(`Pressed “${proposal.target.label}”.`);
    }
  } catch (error) {
    if (run.stopped) return;
    const message = error.message || "Could not perform the approved step.";
    setStatus(message);
    await addChatMessage("assistant", message, true);
  } finally {
    approveButton.disabled = false;
  }
}

micButton.addEventListener("click", toggleVoiceInput);
approveButton.addEventListener("click", approveStep);
exportConversationLogsButton?.addEventListener("click", exportConversationLogs);
clearConversationLogsButton?.addEventListener("click", clearConversationLogs);
settingsButton.addEventListener("click", () => {
  const showSettings = settingsView.hidden;
  settingsView.hidden = !showSettings;
  chatView.hidden = showSettings;
  if (typeof updateControls === "function") updateControls();
  settingsButton.title = showSettings ? "Back to chat" : "Settings";
  settingsButton.setAttribute("aria-label", settingsButton.title);
  settingsButton.setAttribute("aria-expanded", String(showSettings));
});
taskInput.addEventListener("keydown", event => {
  const isEnter = event.key === "Enter" || event.keyCode === 13;
  if (isEnter && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (isListening) speechRecognition?.stop();
    else if (taskInput.value.trim()) runTask();
  }
});

pageConsent.addEventListener("change", async () => {
  try {
    await chrome.storage.session.set({ doitPageConsent: pageConsent.checked });
    setStatus(pageConsent.checked ? "Consent saved for this browser session." : "Session consent revoked.");
  } catch (error) {
    pageConsent.checked = !pageConsent.checked;
    setStatus(error.message || "Could not update session consent.");
  }
});

refreshConversationLogStatus();

Promise.all([
  chrome.storage.session.get(["doitTask", "doitPageConsent"]),
  chrome.storage.local.get("doitPopupWidth"),
]).then(async ([session, settings]) => {
  pageConsent.checked = session.doitPageConsent !== false;
  pageConsent.disabled = false;
  const width = Math.min(720, Math.max(320, Number(settings.doitPopupWidth) || 380));
  document.documentElement.style.setProperty("--popup-width", `${width}px`);
  const { doitTask } = session;
  if (doitTask && (pinnedTabId === null || doitTask.tabId === pinnedTabId)) {
    taskState = {
      ...doitTask,
      id: typeof doitTask.id === "string" ? doitTask.id : crypto.randomUUID(),
      createdAt: typeof doitTask.createdAt === "string" ? doitTask.createdAt : new Date().toISOString(),
      steps: Array.isArray(doitTask.steps) ? doitTask.steps : [],
      visited: Array.isArray(doitTask.visited) ? doitTask.visited : [],
      chat: Array.isArray(doitTask.chat) ? doitTask.chat : [],
    };
    if (taskState.task && !taskState.chat.length) {
      taskState.chat.push({ role: "user", text: taskState.task });
    }
  }
  renderChat();
  renderSources();
}).catch(error => {
  pageConsent.checked = false;
  pageConsent.disabled = true;
  setStatus(error.message || "Could not restore this browser session.");
});
