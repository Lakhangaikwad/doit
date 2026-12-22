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
const sourcesSection = document.getElementById("sourcesSection");
const sourcesCount = document.getElementById("sourcesCount");
const sources = document.getElementById("sources");
const conversationLogStatus = document.getElementById("conversationLogStatus");
const exportConversationLogsButton = document.getElementById("exportConversationLogsButton");
const clearConversationLogsButton = document.getElementById("clearConversationLogsButton");
const MAX_AUTO_ACTIONS = 5;
const MAX_SAVED_CONVERSATIONS = 100;
const MAX_LOG_TEXT_LENGTH = 1000;

let taskState = { id: "", createdAt: "", task: "", steps: [], visited: [], chat: [] };
let activeTabId = null;
let currentPage = null;
let pendingProposal = null;
let speechRecognition = null;
let isListening = false;
let speechBaseText = "";
let speechFinalText = "";
let speechErrorMessage = "";
let isTaskRunning = false;

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, response => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else if (response?.error) reject(new Error(response.error));
      else resolve(response);
    });
  });
}

function setStatus(message, loading = false) {
  status.textContent = message;
  status.classList.toggle("is-loading", loading);
}

function setListeningState(listening) {
  isListening = listening;
  micButton.classList.toggle("is-listening", listening);
  micButton.setAttribute("aria-pressed", String(listening));
  micButton.setAttribute("aria-label", listening ? "Stop voice input" : "Start voice input");
  micButton.title = listening ? "Click to stop and send your voice request." : "Voice input uses browser speech recognition; audio may be processed by its speech service.";
  taskInput.readOnly = listening;
  micButton.disabled = isTaskRunning;
}

function speechErrorMessageFor(code) {
  const messages = {
    "audio-capture": "No microphone was found. Connect a microphone and try again.",
    "network": "The browser couldn't reach its speech recognition service.",
    "no-speech": "No speech was detected. Click the mic to try again.",
    "not-allowed": "Microphone or speech access is blocked. Check Chrome's microphone settings and try again.",
    "service-not-allowed": "The browser's speech recognition service is unavailable or not allowed.",
    "language-not-supported": "Speech recognition doesn't support the browser's current language.",
    "aborted": "Voice input was canceled.",
  };
  return messages[code] || "Voice input failed. Check microphone access and try again.";
}

async function toggleVoiceInput() {
  if (isListening) {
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

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser can't request microphone access from the extension panel.");
    }
    setStatus("Requesting microphone permission...");
    const microphoneStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    microphoneStream.getTracks().forEach(track => track.stop());

    const recognition = new SpeechRecognitionApi();
    speechRecognition = recognition;
    speechBaseText = taskInput.value.trim();
    speechFinalText = "";
    speechErrorMessage = "";
    recognition.lang = navigator.language || "en-US";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => setStatus("Listening. Speak your request; click the mic to stop.");
    recognition.onresult = event => {
      let interimText = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result[0]?.transcript?.trim();
        if (!transcript) continue;
        if (result.isFinal) speechFinalText = [speechFinalText, transcript].filter(Boolean).join(" ");
        else interimText = [interimText, transcript].filter(Boolean).join(" ");
      }
      taskInput.value = [speechBaseText, speechFinalText, interimText].filter(Boolean).join(" ");
    };
    recognition.onerror = event => {
      speechErrorMessage = speechErrorMessageFor(event.error);
      setListeningState(false);
      setStatus(speechErrorMessage);
    };
    recognition.onend = () => {
      const transcript = speechFinalText.trim();
      speechRecognition = null;
      setListeningState(false);
      if (speechErrorMessage) {
        setStatus(speechErrorMessage);
        return;
      }
      if (!transcript) {
        setStatus("No speech was detected. Click the mic to try again.");
        return;
      }
      taskInput.value = [speechBaseText, transcript].filter(Boolean).join(" ");
      setStatus("Sending your voice request...");
      runTask();
    };
    setListeningState(true);
    setStatus("Starting microphone...");
    recognition.start();
  } catch (error) {
    speechRecognition = null;
    setListeningState(false);
    const message = error.name === "NotAllowedError" || error.name === "SecurityError"
      ? "Microphone access was blocked without a prompt. Check chrome://settings/content/microphone and Windows Settings > Privacy & security > Microphone, including desktop-app access, then try again."
      : error.name === "NotFoundError"
        ? "No microphone was found. Connect a microphone and try again."
        : error.message || "Could not start voice input.";
    setStatus(message);
  }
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

function renderChat() {
  chatTranscript.replaceChildren();
  if (!taskState.chat.length) {
    chatTranscript.append(makeChatMessage(
      "assistant",
      "Tell me what you want to find or do. I can use visible same-site controls, search, scroll, and complete eligible ordinary forms when you explicitly ask. I'll check the page after each action and report what I can verify.",
    ));
  } else {
    taskState.chat.forEach(item => {
      chatTranscript.append(makeChatMessage(item.role, item.text, item.error));
    });
  }
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

async function addChatMessage(role, text, isError = false) {
  const item = { role, text, error: isError };
  taskState.chat.push(item);
  taskState.chat = taskState.chat.slice(-40);
  chatTranscript.append(makeChatMessage(role, text, isError));
  chatMessages.scrollTop = chatMessages.scrollHeight;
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
  if (allowed) return true;
  return chrome.permissions.request({ origins: [pattern] });
}

async function getActiveTab() {
  const query = document.body.classList.contains("sidepanel-page")
    ? { active: true, lastFocusedWindow: true }
    : { active: true, currentWindow: true };
  const [tab] = await chrome.tabs.query(query);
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

function resolveClickTarget(proposal, page) {
  const interactions = page.interactions || [];
  const targetName = normalizeInteractionText(proposal.targetName);
  const targetRole = normalizeInteractionText(proposal.targetRole);
  if (targetName) {
    const matches = interactions.filter(item => normalizeInteractionText(item.label) === targetName
      && (!targetRole || normalizeInteractionText(item.role) === targetRole)
      && (!proposal.targetScope || normalizeInteractionText(item.scope) === normalizeInteractionText(proposal.targetScope))
      && (!proposal.targetContext || normalizeInteractionText(item.context) === normalizeInteractionText(proposal.targetContext)));
    return { control: matches.length === 1 ? matches[0] : null, matchCount: matches.length };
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
    })),
    fields: (page.fields || []).map(item => ({ label: item.label, currentValue: item.currentValue })),
    media: (page.media || []).map(item => ({
      type: item.type,
      playing: item.playing,
      paused: item.paused,
      ended: item.ended,
      error: item.error,
      currentTime: item.currentTime,
    })),
  };
}

function verifyAction(action, page) {
  const after = snapshotPageState(page);
  const changed = JSON.stringify(action.before) !== JSON.stringify(after);
  const contentChanged = action.before.url !== after.url
    || action.before.title !== after.title
    || action.before.text !== after.text
    || JSON.stringify(action.before.interactions) !== JSON.stringify(after.interactions);
  if (action.type === "fill_field") {
    const field = page.fields?.find(item => item.index === action.fieldIndex && item.label === action.fieldLabel);
    const selectedOption = field?.type === "select"
      ? field.options?.find(option => option.value === action.value)
      : null;
    const expectedValue = selectedOption?.label ?? action.value;
    const verified = !!field && field.currentValue === expectedValue;
    return {
      message: verified
        ? `Verified: "${field.label}" now contains the requested value.`
        : `I couldn't verify that "${action.fieldLabel}" received the requested value.`,
      retryFill: !!field && !verified,
    };
  }
  if (action.type === "search") {
    if (!action.submitted) {
      const field = page.fields?.find(item => item.index === action.fieldIndex && item.label === action.fieldLabel);
      return {
        message: field?.currentValue === action.value
          ? "Verified: the search term is in the search field; checking for its visible search control."
          : "I couldn't verify that the search term was entered.",
      };
    }
    return {
      message: contentChanged
        ? "Verified: the search updated the page."
        : "The search was submitted, but the page hasn't visibly changed yet.",
    };
  }
  if (action.type === "submit_form") {
    return {
      message: contentChanged
        ? "The page changed after the form was submitted."
        : "The form was submitted, but no visible confirmation appeared; I won't submit it again automatically.",
    };
  }
  if (action.type === "scroll") {
    return {
      message: page.scrollY !== action.before.scrollY
        ? "Verified: the page scrolled."
        : "The page did not move; it may already be at that scroll boundary.",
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
      && ["expanded", "pressed", "selected", "current"].some(key => beforeTarget[key] !== afterTarget[key])) {
      return { message: `Verified: "${action.label}" changed its selected or expanded state.` };
    }
    const playing = (page.media || []).some(item => item.playing);
    const pauseControl = (page.interactions || []).some(item => /\b(pause|stop)\b/i.test(item.label)
      && normalizeInteractionText(item.scope) === normalizeInteractionText(action.scope));
    if (/\b(play|resume)\b/i.test(action.label)) {
      if (playing || pauseControl) return { message: `Verified: "${action.label}" started playback.` };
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
      message: changed
        ? `Verified: the page changed after clicking "${action.label}".`
        : `Clicked "${action.label}", but I couldn't verify a visible change.`,
    };
  }
  return { message: "The action completed; I checked the updated page." };
}

async function runTask() {
  if (isTaskRunning) return;
  if (isListening) {
    speechRecognition?.stop();
    return;
  }
  const submittedTask = taskInput.value.trim();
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

  isTaskRunning = true;
  micButton.disabled = true;
  hideProposal();
  try {
    const isNewTask = taskState.task !== task;
    if (isNewTask) {
      taskState = {
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        task,
        steps: [],
        visited: [],
        chat: [],
      };
      renderChat();
      renderSources();
      await addChatMessage("user", task);
    }
    taskInput.value = "";
    setStatus("Checking access to the current site...");
    const tab = await getActiveTab();
    activeTabId = tab.id;
    const allowed = await requestSiteAccess(tab.url);
    if (!allowed) throw new Error("Site access was not granted.");

    const seenActions = new Set();
    const completedSearches = new Map();
    let autoActionCount = 0;
    let targetCorrectionCount = 0;
    let fieldCorrectionCount = 0;
    let malformedSearchRetryCount = 0;
    let malformedClickRetryCount = 0;
    let pendingVerification = null;
    const rejectMismatchedField = async message => {
      taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: message });
      taskState.steps = taskState.steps.slice(-8);
      await persistTaskState();
      if (fieldCorrectionCount < 1) {
        fieldCorrectionCount += 1;
        await addChatMessage("assistant", `${message} I'll re-check for a matching field.`);
        return true;
      }
      await addChatMessage("assistant", message);
      setStatus("The requested field could not be identified safely.");
      return false;
    };
    while (true) {
      setStatus("Inspecting the current page...");
      const captured = await sendMessage({ type: "DOIT_CAPTURE_PAGE", tabId: activeTabId });
      currentPage = captured.page;
      if (!currentPage?.text) throw new Error("No readable page text was found.");

      if (pendingVerification) {
        const verification = verifyAction(pendingVerification, currentPage);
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
            await sendMessage({
              type: "DOIT_FILL_FIELD",
              tabId: activeTabId,
              fieldIndex: field.index,
              fieldLabel: field.label,
              value: pendingVerification.value,
            });
            await addChatMessage("assistant", `Retried filling "${field.label}". Checking it again...`);
            await new Promise(resolve => setTimeout(resolve, 350));
            continue;
          }
          if (pendingVerification.retryCount >= 1) {
            const message = `I still couldn't verify the value in "${pendingVerification.fieldLabel}" after one retry.`;
            await addChatMessage("assistant", message);
            taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: message });
            taskState.steps = taskState.steps.slice(-8);
            await persistTaskState();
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
            await sendMessage({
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
            await new Promise(resolve => setTimeout(resolve, 900));
            continue;
          }
          if (pendingVerification.retryCount >= 1) {
            const message = "Playback still isn't detected after one retry. Check the site's player or choose another listed result.";
            await addChatMessage("assistant", message);
            taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: message });
            taskState.steps = taskState.steps.slice(-8);
            await persistTaskState();
            setStatus("Playback could not be verified after one retry.");
            return;
          }
        }
        await addChatMessage("assistant", verification.message);
        taskState.steps.push({
          url: currentPage.url,
          title: currentPage.title,
          result: `Action verification: ${verification.message}`,
        });
        taskState.steps = taskState.steps.slice(-8);
        await persistTaskState();
        pendingVerification = null;
      }

      if (!taskState.visited.some(item => item.url === currentPage.url)) {
        taskState.visited.push({ url: currentPage.url, title: currentPage.title });
      }
      await persistTaskState();
      renderSources();

      setStatus("Thinking", true);
      let result;
      try {
        result = await sendMessage({
          type: "DOIT_ASK_MODEL",
          task,
          page: currentPage,
          history: taskState.steps,
        });
      } catch (error) {
        const incompleteSearch = /incomplete search action/i.test(error.message || "");
        const incompleteClick = /incomplete click action/i.test(error.message || "");
        const canRetryMalformedAction = incompleteSearch
          ? malformedSearchRetryCount < 1
          : incompleteClick && malformedClickRetryCount < 1;
        if (canRetryMalformedAction) {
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
          await persistTaskState();
          await addChatMessage("assistant", incompleteSearch
            ? "The model returned an incomplete search step. I'll re-check the page and ask once more."
            : "The model returned an incomplete click target. I'll re-check the listed controls and ask once more.");
          continue;
        }
        throw error;
      }
      const proposal = result.proposal;
      taskState.steps.push({ url: currentPage.url, title: currentPage.title, result: proposal.type === "answer" ? proposal.answer : proposal.reason });
      taskState.steps = taskState.steps.slice(-8);
      await persistTaskState();

      if (proposal.type === "answer") {
        await addChatMessage("assistant", proposal.answer);
        setStatus("Research response ready. Check the source pages below.");
        return;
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
              await sendMessage({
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
              await new Promise(resolve => setTimeout(resolve, 800));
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
          await addChatMessage("assistant", `Paused after ${MAX_AUTO_ACTIONS} automatic actions. Send again if you want me to continue.`);
          setStatus("Paused safely after several automatic actions.");
          return;
        }
        seenActions.add(signature);
        autoActionCount += 1;
        setStatus(`Searching for "${proposal.value}"...`);
        await addChatMessage("assistant", `Searching for "${proposal.value}". ${proposal.reason}`);
        const searchResult = await sendMessage({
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
          fieldIndex: field.index,
          fieldLabel: field.label,
          value: proposal.value,
          submitted: searchResult.submitted,
          before: snapshotPageState(currentPage),
        };
        await new Promise(resolve => setTimeout(resolve, 800));
        await addChatMessage("assistant", searchResult.submitted
          ? "Search submitted. Checking the results..."
          : "Search field filled. Checking for a search control...");
        continue;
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
            await addChatMessage("assistant", `Paused after ${MAX_AUTO_ACTIONS} automatic actions. Send again if you want me to continue.`);
            setStatus("Paused safely after several automatic actions.");
            return;
          }
          seenActions.add(signature);
          autoActionCount += 1;
          setStatus(`Filling "${field.label}"...`);
          await addChatMessage("assistant", `Filling "${field.label}". ${proposal.reason}`);
          await sendMessage({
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
          await new Promise(resolve => setTimeout(resolve, 350));
          continue;
        }
      }

      if (proposal.type === "submit_form") {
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
          await addChatMessage("assistant", `Paused after ${MAX_AUTO_ACTIONS} automatic actions. Send again if you want me to continue.`);
          setStatus("Paused safely after several automatic actions.");
          return;
        }
        seenActions.add(signature);
        autoActionCount += 1;
        setStatus("Submitting the requested same-site form...");
        await addChatMessage("assistant", `Submitting the form. ${proposal.reason}`);
        await sendMessage({
          type: "DOIT_SUBMIT_FORM",
          tabId: activeTabId,
          formIndex: form.index,
          formAction: form.action,
          formMethod: form.method,
        });
        pendingVerification = {
          type: "submit_form",
          before: snapshotPageState(currentPage),
        };
        await addChatMessage("assistant", "Form submitted. Checking the updated page...");
        await new Promise(resolve => setTimeout(resolve, 800));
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
          await persistTaskState();
          if (targetCorrectionCount < 1) {
            targetCorrectionCount += 1;
            await addChatMessage("assistant", `${message} I'll re-check the page and try to identify the right control.`);
            continue;
          }
          await addChatMessage("assistant", message);
          setStatus("No safe, unique target was available; nothing was clicked.");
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
          await addChatMessage("assistant", `Paused after ${MAX_AUTO_ACTIONS} in-page actions. Send again if you want me to continue.`);
          setStatus("Paused safely after several in-page actions.");
          return;
        }
        seenActions.add(signature);
        autoActionCount += 1;
        setStatus(`Moving the pointer to ${control.label}...`);
        await addChatMessage("assistant", `Clicking "${control.label}". ${proposal.reason}`);
        await sendMessage({
          type: "DOIT_CLICK_ELEMENT",
          tabId: activeTabId,
          label: control.label,
          kind: control.kind,
          href: control.href,
          role: control.role,
          scope: control.scope,
          context: control.context,
        });
        pendingVerification = {
          type: "click_element",
          label: control.label,
          kind: control.kind,
          href: control.href,
          role: control.role,
          scope: control.scope,
          context: control.context,
          categoryNavigation: isCategoryNavigationIntent(task),
          before: snapshotPageState(currentPage),
          retryCount: 0,
        };
        await addChatMessage("assistant", `Clicked "${control.label}". Checking the updated page...`);
        await new Promise(resolve => setTimeout(resolve, 800));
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
          await addChatMessage("assistant", `Paused after ${MAX_AUTO_ACTIONS} in-page actions. Send again if you want me to continue.`);
          setStatus("Paused safely after several in-page actions.");
          return;
        }
        seenActions.add(signature);
        autoActionCount += 1;
        setStatus(`Moving the pointer and scrolling ${proposal.direction}...`);
        await addChatMessage("assistant", `Scrolling ${proposal.direction}. ${proposal.reason}`);
        await sendMessage({ type: "DOIT_SCROLL", tabId: activeTabId, direction: proposal.direction });
        pendingVerification = {
          type: "scroll",
          before: snapshotPageState(currentPage),
        };
        await addChatMessage("assistant", "Scrolled. Checking the updated page...");
        await new Promise(resolve => setTimeout(resolve, 700));
        continue;
      }

      showProposal(proposal, currentPage);
      if (!proposalSection.hidden) {
        await addChatMessage("assistant", `Suggested next step: ${proposal.reason}`);
      }
      setStatus(proposalSection.hidden ? "No safe next step was available." : "Review the proposed field value.");
      return;
    }
  } catch (error) {
    const message = error.message || "Could not complete the research step.";
    setStatus(message);
    await addChatMessage("assistant", message, true);
  } finally {
    isTaskRunning = false;
    micButton.disabled = false;
  }
}

async function approveStep() {
  if (!pendingProposal || !activeTabId) return;
  approveButton.disabled = true;
  try {
    if (pendingProposal.type === "fill_field") {
      await sendMessage({
        type: "DOIT_FILL_FIELD",
        tabId: activeTabId,
        fieldIndex: pendingProposal.fieldIndex,
        fieldLabel: pendingProposal.fieldLabel,
        value: pendingProposal.value,
      });
      await addChatMessage("assistant", `Filled the approved field: ${pendingProposal.fieldLabel}`);
      setStatus("Filled the approved field. Review the page before continuing.");
    }
    hideProposal();
  } catch (error) {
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
  settingsButton.textContent = showSettings ? "\u2190" : "\u2699";
  settingsButton.title = showSettings ? "Back to chat" : "Settings";
  settingsButton.setAttribute("aria-label", settingsButton.title);
  settingsButton.setAttribute("aria-expanded", String(showSettings));
});
taskInput.addEventListener("keydown", event => {
  const isEnter = event.key === "Enter" || event.keyCode === 13;
  if (isEnter && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (isListening) speechRecognition?.stop();
    else runTask();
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
  if (doitTask) {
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
  if (!doitTask) return;
  renderSources();
  if (taskState.task) setStatus("Restored this chat. Send to continue on the active page.");
  if (taskState.task) await persistTaskState();
}).catch(error => {
  pageConsent.checked = false;
  pageConsent.disabled = true;
  setStatus(error.message || "Could not restore this browser session.");
});
