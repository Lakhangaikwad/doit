// Shared by the toolbar, side panel and tab-bound floating window.
const actMode = document.getElementById("actMode");
const guideMode = document.getElementById("guideMode");
const sendButton = document.getElementById("sendButton");
const stopButton = document.getElementById("stopButton");
const continueButton = document.getElementById("continueButton");
const cancelVoice = document.getElementById("cancelVoice");
const floatButton = document.getElementById("floatButton");
const minimizeButton = document.getElementById("minimizeButton");
const newTaskButton = document.getElementById("newTaskButton");
const tabName = document.getElementById("tabName");
const activityButton = document.getElementById("activityButton");
const taskUsage = document.getElementById("taskUsage");
const activityCount = document.getElementById("activityCount");
const welcome = document.getElementById("welcome");
const chatMain = document.getElementById("chatMain");
const liveRow = document.getElementById("liveRow");
const shortcutHint = document.getElementById("shortcutHint");
const floating = pinnedTabId !== null;
let lastHeight = 0;

document.body.classList.toggle("floating-page", floating);
// Layer two waves in the side panel. The same palette carries through to
// the compact mic animation, without requiring an audio stream to draw it.
if (document.body.classList.contains("sidepanel-page")) {
  const ribbon = document.querySelector(".ribbon");
  for (let index = 0; index < 25; index++) {
    const t = index / 24;
    const path = document.createElementNS(ribbon.namespaceURI, "path");
    const y = 48 + Math.sin(t * Math.PI * 2) * 10;
    path.setAttribute("d", `M0 53 C55 54 61 ${-16 + 127*t} 125 ${y}
      S200 ${104 - 110*t} 253 ${54 - t*16} Q272 51 300 48`);
    path.setAttribute("opacity", .25 + .55 * Math.abs(2*t - 1));
    ribbon.append(path);
  }
}
for (const wave of document.querySelectorAll(".wave")) {
  for (let i = -12; i <= 12; i++) {
    const line = document.createElement("i");
    line.style.setProperty("--height", (0.12 + (1 - Math.abs(i) / 13) * (0.5 + 0.38 * Math.cos(i * 1.65))) * 100 + "%");
    line.style.animationDelay = (i * 47 - 700) + "ms";
    wave.append(line);
  }
}

function fitFloatingWindow() {
  if (!floating) return;
  const expanded = chatMain.classList.contains("expanded") || pendingProposal;
  const target = !settingsView.hidden ? 600
    : expanded ? 560
    : !chatMain.hidden ? Math.min(490, 336 + Math.max(0, chatTranscript.scrollHeight - 40))
    : 245 + Math.max(0, Math.min(100, taskInput.scrollHeight) - 25);
  if (target === lastHeight) return;
  lastHeight = target;
  chrome.windows.getCurrent().then(win => {
    if (win.state !== "normal" || target !== lastHeight) return;
    // Account for Chrome's title bar, which differs between platforms.
    const height = Math.min(screen.availHeight, target + Math.max(0, outerHeight - innerHeight));
    return chrome.windows.update(win.id, { height });
  }).catch(() => {}); // The user can also resize the native window.
}

function updateControls() {
  const hasDraft = !!taskInput.value.trim();
  const hasChat = taskState.chat.length > 0;
  const guiding = guideMode.getAttribute("aria-pressed") === "true";
  const busy = isListening || isTaskRunning;
  document.body.classList.toggle("view-settings", !settingsView.hidden);
  document.body.classList.toggle("is-running", isTaskRunning);
  document.body.classList.toggle("is-listening", isListening);
  micButton.classList.toggle("hands-free", isListening && speechRecognition?.continuous && !hasDraft);
  document.body.classList.toggle("has-draft", hasDraft);
  document.body.classList.toggle("is-guiding", guiding);
  welcome.hidden = hasChat || busy || hasDraft;
  chatMain.hidden = !hasChat && !pendingProposal;
  const paused = !!taskState.paused && !isTaskRunning;
  if (isListening && !isTaskRunning && !status.textContent) status.textContent = "Listening. Say what to do next.";
  liveRow.hidden = !busy && !paused && (!status.textContent || status.textContent === taskState.chat.at(-1)?.text);
  stopButton.hidden = !isTaskRunning;
  continueButton.hidden = !paused;
  cancelVoice.hidden = !isListening || (speechRecognition?.continuous && !hasDraft);
  sendButton.hidden = !hasDraft || isListening;
  sendButton.title = isTaskRunning ? "Stop and send new request" : "Send request (Enter)";
  sendButton.setAttribute("aria-label", sendButton.title);
  if (isTaskRunning) {
    micButton.disabled = false;
    if (!isListening) {
      micButton.title = voiceMode === "handsfree"
        ? "Talk while this task runs to change it" : "Stop this task and dictate a new request";
    }
  } else if (!isListening) {
    micButton.title = "Dictate and send a request. Your browser may process audio through its speech service.";
  }
  newTaskButton.hidden = !hasChat || !settingsView.hidden;
  newTaskButton.disabled = busy;
  settingsButton.disabled = busy;
  modelShortcut.disabled = busy;
  modelSwitcher.disabled = busy;
  actMode.disabled = guideMode.disabled = isTaskRunning;
  floatButton.hidden = floating || !settingsView.hidden;
  floatButton.disabled = busy;
  minimizeButton.hidden = !floating || !settingsView.hidden;
  const usage = taskState.usage;
  taskUsage.hidden = !usage || (isTaskRunning && !usage.requests);
  if (usage) {
    const calls = usage.requests === 1 ? "1 model request" : usage.requests + " model requests";
    const counts = usage.input.toLocaleString() + " in · " + usage.output.toLocaleString() + " out";
    const totals = usage.reported ? counts + (usage.reported < usage.requests ? " (partial)" : "") : "Tokens unavailable";
    taskUsage.textContent = "This request · " + (usage.requests ? calls + " · " + totals : "0 model tokens");
  }
  activityCount.textContent = "Activity (" + taskState.chat.length + ")";
  taskInput.placeholder = isListening ? "Listening…" : isTaskRunning ? "Send a new instruction to take over…"
    : guiding ? "What should I point out?" : "What should I do on this page?";
  taskInput.style.height = "auto";
  taskInput.style.height = Math.min(taskInput.scrollHeight, 100) + "px";
  shortcutHint.textContent = isTaskRunning ? isListening ? "Say “stop” or press Esc" : "Esc to stop"
    : isListening ? "Esc to turn off mic"
    : hasDraft ? "Enter to send" : guiding ? "Point only" : "Type or speak";
  fitFloatingWindow();
}

function chooseMode(guide) {
  if (isTaskRunning) return;
  if (guideMode.getAttribute("aria-pressed") === String(guide)) {
    taskInput.focus();
    return;
  }
  guideMode.setAttribute("aria-pressed", String(guide));
  actMode.setAttribute("aria-pressed", String(!guide));
  hideProposal();
  if (isListening) updateControls();
  else setStatus("");
  taskInput.focus();
}

function endDictation(keepTranscript) {
  const recognition = speechRecognition;
  if (!recognition) return;
  speechRecognition = null;
  if (!keepTranscript) taskInput.value = recognition.draft;
  recognition.abort();
  setListeningState(false);
  if (isTaskRunning) updateControls();
  else setStatus("");
  taskInput.focus();
}

async function showTabName() {
  if (isTaskRunning) return;
  try {
    const tab = await getActiveTab();
    tabName.textContent = new URL(tab.url).hostname.replace(/^www\./, "");
    tabName.title = (floating ? "Linked tab · " : "") + (tab.title || tabName.textContent);
  } catch {
    tabName.textContent = floating ? "Return to linked tab" : "Current tab";
    tabName.removeAttribute("title");
  }
}

actMode.addEventListener("click", () => chooseMode(false));
guideMode.addEventListener("click", () => chooseMode(true));
sendButton.addEventListener("click", () => runTask());
stopButton.addEventListener("click", () => stopTask());
continueButton.addEventListener("click", () => runTask("continue"));
cancelVoice.addEventListener("click", () => endDictation(false));
taskInput.addEventListener("input", updateControls);
taskInput.addEventListener("click", () => {
  if (isListening) endDictation(true);
});

for (const button of document.querySelectorAll("[data-prompt]")) {
  button.addEventListener("click", () => {
    chooseMode(button.dataset.guide === "true");
    taskInput.value = button.dataset.prompt;
    taskInput.setSelectionRange(taskInput.value.length, taskInput.value.length);
    updateControls();
  });
}

document.getElementById("dismissProposal").addEventListener("click", () => {
  hideProposal();
  setStatus("Skipped. Nothing was changed.");
});

activityButton.addEventListener("click", () => {
  const expanded = activityButton.getAttribute("aria-expanded") !== "true";
  activityButton.setAttribute("aria-expanded", String(expanded));
  chatMain.classList.toggle("expanded", expanded);
  chatMessages.scrollTop = 0;
  fitFloatingWindow();
});

document.addEventListener("click", event => {
  if (sourcesSection.open && !sourcesSection.contains(event.target)) sourcesSection.open = false;
});

newTaskButton.addEventListener("click", async () => {
  if (isTaskRunning || isListening) return;
  taskState = { id: "", createdAt: "", task: "", chat: [], steps: [], visited: [] };
  activeTabId = null;
  currentPage = null;
  hideProposal();
  sourcesSection.open = false;
  activityButton.setAttribute("aria-expanded", "false");
  chatMain.classList.remove("expanded");
  taskInput.value = "";
  setStatus("");
  renderChat();
  renderSources();
  taskInput.focus();
  await chrome.storage.session.remove("doitTask");
});

floatButton.addEventListener("click", async () => {
  try {
    const tab = await getActiveTab();
    const draft = { text: taskInput.value, guide: guideMode.getAttribute("aria-pressed") === "true" };
    await sendMessage({ type: "DOIT_OPEN_FLOATING", tabId: tab.id, draft });
  } catch (error) {
    setStatus(error.message || "Open a regular webpage to use a floating window.");
  }
});

async function takeDraft() {
  const draft = await sendMessage({ type: "DOIT_TAKE_DRAFT", tabId: pinnedTabId }).catch(() => null);
  if (!draft || isTaskRunning || isListening || pendingProposal || taskInput.value) return;
  chooseMode(draft.guide === true);
  taskInput.value = draft.text;
  updateControls();
}

if (floating) {
  chrome.runtime.onMessage.addListener(message => {
    if (message.type === "DOIT_DRAFT_READY" && message.tabId === pinnedTabId) takeDraft();
  });
  takeDraft();
}

minimizeButton.addEventListener("click", async () => {
  const win = await chrome.windows.getCurrent();
  await chrome.windows.update(win.id, { state: "minimized" });
});

document.addEventListener("keydown", event => {
  if (event.isComposing || event.repeat) return;
  if (event.key === "Escape") {
    if (isTaskRunning) stopTask();
    else if (isListening) endDictation(false);
    else if (!settingsView.hidden) settingsButton.click();
    else if (sourcesSection.open) sourcesSection.open = false;
    else if (pendingProposal) document.getElementById("dismissProposal").click();
    else return;
    event.preventDefault();
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d" && settingsView.hidden) {
    event.preventDefault();
    if (isListening) endDictation(true);
    else toggleVoiceInput();
  }
});

window.addEventListener("pagehide", () => {
  if (isTaskRunning) stopTask();
  if (isListening) endDictation(false);
});
window.addEventListener("focus", showTabName);
settingsButton.addEventListener("click", () => {
  if (settingsView.hidden) taskInput.focus();
});
// The user pressed Esc twice on the page that this window is working on.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "DOIT_PAGE_STOP" && isTaskRunning && sender.tab?.id === activeTabId) stopTask();
});
chrome.tabs.onActivated.addListener(showTabName);
chrome.tabs.onUpdated.addListener((_id, changes, tab) => {
  if (changes.url && tab.active) showTabName();
});
chrome.commands.getAll().then(commands => {
  const shortcut = commands.find(command => command.name === "toggle-floating")?.shortcut;
  if (shortcut) floatButton.title = "Open floating window (" + shortcut + ")";
});
showTabName();
updateControls();
taskInput.focus();
