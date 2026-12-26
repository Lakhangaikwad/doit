const heading = document.getElementById("heading");
const message = document.getElementById("message");
const allow = document.getElementById("allow");
const done = document.getElementById("done");
const help = document.getElementById("help");
const openTab = document.getElementById("openTab");
const settings = document.getElementById("settings");
const platform = navigator.userAgentData?.platform || navigator.platform || "";

document.getElementById("systemHelp").textContent = /mac/i.test(platform)
  ? "On your Mac, open System Settings → Privacy & Security → Microphone. Turn on access for your browser."
  : /win/i.test(platform)
    ? "In Windows Settings → Privacy & security → Microphone, enable microphone access for desktop apps."
    : "Check that your system privacy settings allow your browser to use the microphone.";

function showBlocked() {
  heading.textContent = "Microphone access is off";
  message.textContent = "If you dismissed the prompt, try again. If no prompt appeared, check these settings first.";
  help.hidden = false;
  allow.textContent = "Try again";
}

// A tab gives Chrome another place to show its native prompt if a popup
// cannot display it. Keep this option available even while a request is pending.
chrome.windows.getCurrent().then(current => {
  if (current.type === "popup" && done.hidden) openTab.hidden = false;
});

async function openBrowserTab(url) {
  const normal = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
  await chrome.tabs.create({ url, windowId: normal.id, active: true });
  await chrome.windows.update(normal.id, { focused: true });
}

openTab.addEventListener("click", async () => {
  try {
    await openBrowserTab(chrome.runtime.getURL("microphone.html"));
    window.close();
  } catch {
    message.textContent = "Could not open a tab. Try again with a normal browser window open.";
  }
});

settings.addEventListener("click", async () => {
  try {
    await openBrowserTab("chrome://settings/content/microphone");
  } catch {
    message.textContent = "Open chrome://settings/content/microphone in a new Chrome tab.";
  }
});

let requested = false;
if (navigator.permissions?.query) {
  navigator.permissions.query({ name: "microphone" }).then(permission => {
    if (requested) return;
    if (permission.state === "denied") showBlocked();
    if (permission.state === "granted") {
      heading.textContent = "Check your microphone";
      message.textContent = "Your browser reports microphone access. Check the device here if voice input still fails.";
      allow.textContent = "Check microphone";
    }
  }).catch(() => {}); // The permission button also works without the Permissions API.
}

allow.addEventListener("click", async () => {
  if (allow.disabled) return;
  requested = true;
  allow.disabled = true;
  help.hidden = true;
  heading.textContent = "Waiting for permission";
  message.textContent = "Choose Allow in the browser prompt. Your computer may ask you to allow the browser too.";
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      heading.textContent = "Microphone unavailable";
      message.textContent = "This browser cannot request microphone access here. Try opening setup in a regular Chrome tab.";
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();

    heading.textContent = "Microphone ready";
    message.textContent = "Return to your webpage, open doit and click the mic to speak. If dictation still fails, check that your browser allows speech recognition.";
    allow.hidden = true;
    openTab.hidden = true;
    done.hidden = false;
    done.focus();
  } catch (error) {
    allow.textContent = "Try again";
    if (["NotAllowedError", "SecurityError"].includes(error.name)) {
      showBlocked();
    } else {
      heading.textContent = "Microphone unavailable";
      message.textContent = error.name === "NotFoundError"
        ? "Connect a microphone and try again."
        : "Check your input device and close other apps that may be using the microphone, then try again.";
    }
  } finally {
    allow.disabled = false;
  }
});

done.addEventListener("click", () => window.close());
