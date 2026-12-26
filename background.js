importScripts("providers.js", "model-context.js", "model-client.js", "floating-window.js");

const MAX_PAGE_TEXT = 18000;

async function applyDisplayMode() {
  const { doitDisplayMode = "popup" } = await chrome.storage.local.get("doitDisplayMode");
  if (doitDisplayMode === "sidepanel") {
    await chrome.action.setPopup({ popup: "" });
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } else {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    await chrome.action.setPopup({ popup: doitDisplayMode === "floating" ? "" : "popup.html" });
  }
}

function refreshDisplayMode() {
  applyDisplayMode().catch(error => console.error("Could not apply doit display mode:", error));
}

chrome.runtime.onInstalled.addListener(refreshDisplayMode);
chrome.runtime.onStartup.addListener(refreshDisplayMode);
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.doitDisplayMode) refreshDisplayMode();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type?.startsWith("DOIT_")) return false;
  if (message.type === "DOIT_OPEN_FLOATING" && !sender.url?.startsWith(chrome.runtime.getURL(""))) return false;
  if (message.type === "DOIT_TAKE_DRAFT") {
    if (sender.url !== chrome.runtime.getURL(`popup.html?tabId=${message.tabId}`)) return false;
    sendResponse(takeFloatingDraft(message.tabId));
    return false;
  }

  handleMessage(message)
    .then(sendResponse)
    .catch(error => sendResponse({ error: error.message || "The request failed." }));
  return true;
});

// Runs in separate popups and side panels must be independently stoppable.
const inFlightTasks = new Map();

async function handleMessage(message) {
  const { type, runId, tabId } = message;
  if (type === "DOIT_OPEN_FLOATING") return openFloatingWindow(tabId, message.draft);
  if (type === "DOIT_STOP_TASK") {
    const pending = inFlightTasks.get(runId);
    if (pending) {
      pending.controller.abort();
      if (pending.pointer) {
        // A pointer animation may already be running in the isolated world.
        await chrome.scripting.executeScript({
          target: { tabId: pending.tabId },
          func: id => {
            globalThis.doitCanceledClick = id;
            globalThis.doitPointer?.cancel(id);
          },
          args: [runId],
        });
      }
    }
    return { ok: true };
  }

  if (!runId) return dispatchMessage(message);
  const controller = new AbortController();
  inFlightTasks.set(runId, { controller, tabId });
  try {
    return await dispatchMessage(message, controller.signal);
  } finally {
    inFlightTasks.delete(runId);
  }
}

// Only inject a Stop signal once the action has passed access checks.
function beginPointer(signal, runId) {
  signal?.throwIfAborted();
  const task = runId && inFlightTasks.get(runId);
  if (task) task.pointer = true;
}

async function dispatchMessage(message, signal) {
  const motion = { runId: message.runId, speed: message.actionSpeed };
  switch (message.type) {
    case "DOIT_CAPTURE_PAGE":
      return captureForTask(message);
    case "DOIT_USER_INPUT":
      return userInput(message.tabId);
    case "DOIT_PAGE_STOP":
      // Handled by the window that runs the task.
      return { ok: true };
    case "DOIT_TEST_MODEL":
      return testModel(message);
    case "DOIT_ASK_MODEL":
      return askModel(message, signal);
    case "DOIT_SCROLL":
      return scrollPage(message.tabId, message.direction, signal);
    case "DOIT_POINT_ELEMENT":
    case "DOIT_CLICK_ELEMENT":
      return clickElement(
        message.tabId,
        message.label,
        message.kind,
        message.href,
        message.role,
        message.scope,
        message.context,
        message.runId,
        message.type === "DOIT_POINT_ELEMENT",
        message.actionSpeed,
        signal,
        message.note,
        message.approved === true,
      );
    case "DOIT_FILL_FIELD":
      return fillField(message.tabId, message.fieldIndex, message.fieldLabel, message.value, null, signal, motion);
    case "DOIT_FILL_FORM":
      return fillForm(message.tabId, message.fields, signal, motion);
    case "DOIT_SEARCH":
      return searchPage(message.tabId, message.fieldIndex, message.fieldLabel, message.formIndex, message.formAction, message.value, signal, motion);
    case "DOIT_SUBMIT_FORM":
      return submitForm(message.tabId, message.formIndex, message.formAction, message.formMethod, signal, motion);
    default:
      throw new Error("Unsupported doit request.");
  }
}

function originPattern(url) {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error("doit can only work on regular HTTP or HTTPS pages.");
  }
  return `${parsed.origin}/*`;
}

async function getWebTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab?.url) throw new Error("The active tab has no accessible webpage.");
  originPattern(tab.url);
  return tab;
}

async function requireSiteAccess(url) {
  const pattern = originPattern(url);
  const allowed = await chrome.permissions.contains({ origins: [pattern] });
  if (!allowed) throw new Error("Allow doit to access this site, then try again.");
}

async function captureForTask({ tabId, trackInput }) {
  if (!trackInput) return capturePage(tabId);
  // Read the marker first so that input during the capture counts as a change.
  const { key } = await userInput(tabId);
  return { ...await capturePage(tabId), userInput: key };
}

// Tracks real mouse and keyboard use on the page. Contents are never recorded.
// Pressing Esc twice on the page stops the task.
async function userInput(tabId) {
  const tab = await getWebTab(tabId);
  await requireSiteAccess(tab.url);
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      let state = globalThis.doitUserInput;
      if (!state) {
        state = globalThis.doitUserInput = { id: crypto.randomUUID(), count: 0, last: 0, escape: 0 };
        const types = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"];
        const record = event => {
          if (!event.isTrusted) return;
          // Chrome can send a move event when content shifts under a still pointer.
          if (event.type === "pointermove" && !event.movementX && !event.movementY) return;
          // Moving the mouse only delays the next step. Other input may change the page.
          if (event.type !== "pointermove") state.count += 1;
          state.last = Date.now();
          if (event.key !== "Escape" || event.repeat) return;
          if (state.last - state.escape < 1000) {
            chrome.runtime.sendMessage({ type: "DOIT_PAGE_STOP" }).catch(() => {});
          }
          state.escape = state.last;
        };
        for (const type of types) addEventListener(type, record, { capture: true, passive: true });
        state.remove = () => {
          for (const type of types) removeEventListener(type, record, { capture: true });
          delete globalThis.doitUserInput;
        };
      }
      // Outlast the model's three minute limit, then clean up.
      clearTimeout(state.timeout);
      state.timeout = setTimeout(state.remove, 240000);
      return { key: `${state.id}:${state.count}`, idle: Date.now() - state.last };
    },
  });
  if (!result?.result) throw new Error("Could not check this page.");
  return result.result;
}

async function loadPageTools(tabId, includeStatus = false) {
  const files = ["page-tools.js"];
  if (includeStatus) files.push("page-status.js");
  else files.push("page-pointer.js");
  await chrome.scripting.executeScript({ target: { tabId }, files });
}

async function capturePage(tabId) {
  const tab = await getWebTab(tabId);
  await requireSiteAccess(tab.url);
  await loadPageTools(tabId, true);
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: maxText => {
      const tools = globalThis.doitPage;
      const { visible } = tools;
      // Discover open roots once per snapshot, in document then breadth-first order.
      const roots = tools.findRoots();
      function* queryAcrossOpenShadowRoots(selector) {
        for (const root of roots) yield* root.querySelectorAll(selector);
      }
      // Stop expensive layout and label reads after enough eligible items are found.
      const collect = (elements, limit, describe) => {
        const matches = [];
        for (const element of elements) {
          const item = describe(element, matches.length);
          if (!item) continue;
          matches.push(item);
          if (matches.length === limit) break;
        }
        return matches;
      };
      const forms = tools.listForms(roots);
      const fields = tools.listFields(roots, forms).map((field, index) => tools.describeField(field, index, forms));
      const text = (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
      const links = collect(queryAcrossOpenShadowRoots("a[href]"), 80, (link, index) => {
        if (!/^https?:/.test(link.href) || !visible(link)) return null;
        const label = (link.innerText || link.getAttribute("aria-label") || link.title || link.href)
          .replace(/\s+/g, " ").trim().slice(0, 180);
        return label ? { index, text: label, url: link.href } : null;
      });
      const neverLabel = /delete|remove|log ?out|sign ?out|buy now|place order|checkout|payment|cancel|reset|revoke|disable|unsubscribe/i;
      // Outside a form these can still send something, so the user approves them.
      const reviewLabel = /submit|send|save|create|confirm/i;
      const unsafeControlLabel = /delete|remove|log ?out|sign ?out|buy now|place order|checkout|payment|submit|send|save|create|confirm|cancel|reset|revoke|disable|unsubscribe/i;
      // A title such as "How to save money" is not a Save command.
      const isUnsafeLink = (label, href) => {
        const { pathname } = new URL(href, location.href);
        return /(?:^|[\/_-])(?:delete|remove|log-?out|sign-?out|checkout|unsubscribe|cancel|revoke|deactivate)(?:$|[\/_.-])/i.test(pathname)
          || /^(?:delete|remove|log ?out|sign ?out|unsubscribe|cancel|revoke|disable|deactivate|buy now|place order|checkout)\b/i.test(label)
          || (label.split(" ").length <= 4 && unsafeControlLabel.test(label));
      };
      const accessibleName = element => {
        const labelledBy = (element.getAttribute("aria-labelledby") || "")
          .split(/\s+/)
          .map(id => document.getElementById(id)?.innerText || "")
          .join(" ");
        return (labelledBy
          || element.getAttribute("aria-label")
          || element.title
          || element.innerText
          || element.textContent
          || "")
          .replace(/\s+/g, " ").trim().slice(0, 160);
      };
      const semanticRole = element => element.getAttribute("role")
        || (element.tagName === "A" ? "link" : ["BUTTON", "SUMMARY"].includes(element.tagName) ? "button" : "");
      const semanticScope = element => {
        const landmark = element.closest('nav, [role="navigation"], [role="tablist"], [role="toolbar"], main, [role="main"], aside, [role="complementary"], [role="region"]');
        if (!landmark) return "page";
        const role = landmark.getAttribute("role")
          || (landmark.tagName === "NAV" ? "navigation" : landmark.tagName === "MAIN" ? "main" : landmark.tagName === "ASIDE" ? "complementary" : "region");
        const name = landmark.getAttribute("aria-label")
          || landmark.title
          || (landmark.getAttribute("aria-labelledby") || "")
            .split(/\s+/)
            .map(id => document.getElementById(id)?.innerText || "")
            .join(" ");
        return `${role}${name ? `: ${name.replace(/\s+/g, " ").trim().slice(0, 100)}` : ""}`;
      };
      const semanticContext = (element, label) => {
        const container = element.closest('[role="row"], tr, [role="listitem"], li, [role="article"]');
        if (!container) return "";
        return (container.innerText || "")
          .replace(label, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 180);
      };
      const describeAction = (element, index) => {
        if (element.disabled || element.getAttribute("aria-disabled") === "true"
          || !visible(element)) return null;
        const form = element.form || element.closest("form");
        if (form && !tools.allowsFormControl(form, element)) return null;
        const role = semanticRole(element);
        const linkHref = element.tagName === "A" ? element.href : element.getAttribute("href");
        const isSameSiteLink = (element.tagName === "A" || role === "link")
          && !!linkHref
          && !element.hasAttribute("download")
          && (!element.target || ["_self", "_blank"].includes(element.target))
          && (() => {
            try {
              const destination = new URL(linkHref, location.href);
              return ["http:", "https:"].includes(destination.protocol) && destination.origin === location.origin;
            } catch {
              return false;
            }
          })();
        const isControl = element.tagName === "BUTTON"
          || element.tagName === "SUMMARY"
          || ["button", "tab", "menuitem", "menuitemcheckbox", "option", "radio", "checkbox", "switch", "combobox"].includes(role)
          || (element.tabIndex === 0 && element.hasAttribute("aria-label"));
        if (!isSameSiteLink && (element.tagName === "A" || role === "link" || !isControl)) return null;
        const label = accessibleName(element);
        if (!label
          || (isSameSiteLink ? isUnsafeLink(label, linkHref) : neverLabel.test(label))
          || (/\bpurchase\b/i.test(label) && !/\bcategory\b/i.test(label))) return null;
        return {
          index,
          label,
          kind: isSameSiteLink ? "same-site-link" : "control",
          href: isSameSiteLink ? new URL(linkHref, location.href).href : "",
          role,
          scope: semanticScope(element),
          context: semanticContext(element, label),
          expanded: element.getAttribute("aria-expanded"),
          pressed: element.getAttribute("aria-pressed"),
          selected: element.getAttribute("aria-selected"),
          current: element.getAttribute("aria-current"),
          checked: element.getAttribute("aria-checked"),
          review: !isSameSiteLink && (reviewLabel.test(label)
            || (["checkbox", "switch"].includes(role) && tools.consent.test(label))),
        };
      };
      const controls = queryAcrossOpenShadowRoots('a[href], [role="link"][href], button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="radio"], [role="checkbox"], [role="switch"], [role="combobox"], summary, [tabindex="0"][aria-label]');
      const interactions = collect(controls, 160, describeAction);
      const media = collect(queryAcrossOpenShadowRoots("audio, video"), 8, element => ({
        type: element.tagName.toLowerCase(),
        playing: !element.paused && !element.ended && !element.error,
        paused: element.paused,
        ended: element.ended,
        error: !!element.error,
        currentTime: Number.isFinite(element.currentTime) ? Math.round(element.currentTime * 10) / 10 : null,
      }));
      return {
        title: document.title,
        url: location.href,
        scrollY: window.scrollY,
        scrollHeight: Math.max(document.body?.scrollHeight || 0, document.documentElement.scrollHeight),
        viewportHeight: window.innerHeight,
        text: text.slice(0, maxText),
        truncated: text.length > maxText,
        links,
        interactions,
        media,
        fields,
        forms: forms.map((form, index) => ({
          index,
          action: form.action,
          method: (form.method || "get").toUpperCase(),
          fields: fields.filter(field => field.formIndex === index).map(field => field.index),
          searchable: fields.some(field => field.formIndex === index && field.searchable),
          submittable: true,
        })),
      };
    },
    args: [MAX_PAGE_TEXT],
  });
  if (!result?.result) throw new Error("Could not read this page.");
  return { page: result.result };
}

async function fillField(tabId, fieldIndex, fieldLabel, value, searchRequest = null, signal, motion) {
  const tab = await getWebTab(tabId);
  await requireSiteAccess(tab.url);
  signal?.throwIfAborted();
  if (!Number.isInteger(fieldIndex) || typeof fieldLabel !== "string" || typeof value !== "string" || value.length > 2000) {
    throw new Error("The requested field value is invalid.");
  }
  if (searchRequest && (!Number.isInteger(searchRequest.formIndex)
    || searchRequest.formIndex < -1
    || typeof searchRequest.formAction !== "string"
    || value.length > 500)) {
    throw new Error("The requested search is invalid.");
  }
  await loadPageTools(tabId);
  beginPointer(signal, motion.runId);
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (requestedIndex, expectedLabel, requestedValue, requestedFormIndex, expectedFormAction, requestedIsSearch, motion) => {
      const tools = globalThis.doitPage;
      return tools.editField(requestedIndex, expectedLabel, requestedValue, motion, (field, forms) => {
        if (tools.fieldType(field) === "combobox") throw new Error("Use the dropdown to select an option.");
        let searchForm = null;
        if (requestedFormIndex >= 0) {
          searchForm = forms[requestedFormIndex];
          if (!searchForm || searchForm !== field.form || searchForm.action !== expectedFormAction || !tools.isSearchField(field)) {
            throw new Error("That field is not part of a safe same-site search form.");
          }
        } else if (requestedIsSearch && (field.form || expectedFormAction || !tools.isSearchField(field))) {
          throw new Error("That field is not a standalone same-site search field.");
        }
        tools.writeField(field, requestedValue);
        if (searchForm) searchForm.requestSubmit();
        else if (requestedIsSearch) {
          // Many search boxes have no form and only react to Enter.
          for (const type of ["keydown", "keypress", "keyup"]) {
            field.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
          }
        }
        return { ok: true, submitted: !!searchForm };
      });
    },
    args: [fieldIndex, fieldLabel, value, searchRequest?.formIndex ?? -1, searchRequest?.formAction ?? "", !!searchRequest, motion],
  });
  if (!result?.result?.ok) throw new Error(searchRequest ? "Could not complete the search." : "Could not fill the requested field.");
  return result.result;
}

// Fills several fields in one step and reports each one. Never submits.
async function fillForm(tabId, entries, signal, motion) {
  const tab = await getWebTab(tabId);
  await requireSiteAccess(tab.url);
  signal?.throwIfAborted();
  if (!Array.isArray(entries) || !entries.length || entries.length > 40 || entries.some(item =>
    !Number.isInteger(item?.fieldIndex) || typeof item.label !== "string"
    || typeof item.value !== "string" || item.value.length > 2000)) {
    throw new Error("The requested form values are invalid.");
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ["page-tools.js", "choice-match.js", "lookup.js", "page-pointer.js"] });
  beginPointer(signal, motion.runId);
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (requested, motion) => {
      const tools = globalThis.doitPage;
      const results = [];
      // Opening a menu can change the DOM. Resolve each field again and
      // finish one lookup before opening another.
      for (const { fieldIndex, label, value } of requested) {
        if (motion.runId && globalThis.doitCanceledClick === motion.runId) break;
        try {
          const progress = requested.length > 1 ? `${results.length + 1} / ${requested.length}` : "";
          const step = { ...motion, progress };
          const result = await tools.editField(fieldIndex, label, value, step, async field => {
            if (tools.fieldType(field) === "combobox") {
              const selected = await globalThis.doitChooseOption(field, value, step);
              return { label, selected };
            }
            tools.writeField(field, value);
            return { label };
          });
          results.push(result);
        } catch (error) {
          results.push({ label, error: error.message });
          if (error.message === "You took over the page.") break;
        }
      }
      return results;
    },
    args: [entries.map(({ fieldIndex, label, value }) => ({ fieldIndex, label, value })), motion],
  });
  if (!Array.isArray(result?.result)) throw new Error("Could not fill this form.");
  return { ok: true, results: result.result };
}

async function searchPage(tabId, fieldIndex, fieldLabel, formIndex, formAction, value, signal, motion) {
  if (!Number.isInteger(formIndex) || formIndex < -1 || typeof formAction !== "string" || typeof value !== "string") {
    throw new Error("The requested search is invalid.");
  }
  const result = await fillField(tabId, fieldIndex, fieldLabel, value, { formIndex, formAction }, signal, motion);
  return { ok: true, submitted: result.submitted };
}

async function submitForm(tabId, formIndex, expectedAction, expectedMethod, signal, motion) {
  const tab = await getWebTab(tabId);
  await requireSiteAccess(tab.url);
  signal?.throwIfAborted();
  if (!Number.isInteger(formIndex)
    || formIndex < 0
    || typeof expectedAction !== "string"
    || !["GET", "POST"].includes(expectedMethod)) {
    throw new Error("The requested form submission is invalid.");
  }
  await loadPageTools(tabId);
  beginPointer(signal, motion.runId);
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (requestedIndex, actionToMatch, methodToMatch, motion) => {
      const tools = globalThis.doitPage;
      const resolve = () => {
        const form = tools.listForms(tools.findRoots())[requestedIndex];
        if (!form) throw new Error("That form is no longer available or does not meet the safety checks.");
        const action = new URL(form.action, location.href);
        const method = (form.method || "get").toUpperCase();
        if (action.href !== actionToMatch || action.origin !== location.origin || method !== methodToMatch
          || (form.target && form.target.toLowerCase() !== "_self")) {
          throw new Error("The form changed or no longer targets this site. Inspect the page again.");
        }
        return form;
      };
      const form = resolve();
      const button = tools.submitButton(form);
      const submit = () => {
        if (resolve() !== form || tools.submitButton(form) !== button) throw new Error("The form changed.");
        const invalid = tools.invalidFields(form);
        if (invalid.length) form.reportValidity();
        else form.requestSubmit(button);
        return { ok: true, invalid };
      };
      if (!button) return submit();
      button.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" });
      return globalThis.doitPointer.act(button, motion, submit);
    },
    args: [formIndex, expectedAction, expectedMethod, motion],
  });
  if (!result?.result?.ok) throw new Error("Could not submit the requested form.");
  return result.result;
}

async function clickElement(tabId, expectedLabel, expectedKind, expectedHref, expectedRole, expectedScope, expectedContext, runId = null, pointOnly = false, actionSpeed = "balanced", signal, note = "", approved = false) {
  const tab = await getWebTab(tabId);
  await requireSiteAccess(tab.url);
  signal?.throwIfAborted();
  if (typeof expectedLabel !== "string"
    || !["control", "same-site-link"].includes(expectedKind)
    || typeof expectedHref !== "string"
    || typeof expectedRole !== "string"
    || typeof expectedScope !== "string"
    || typeof expectedContext !== "string") {
    throw new Error("The requested interactive item is invalid.");
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ["page-pointer.js"] });
  beginPointer(signal, runId);
  const sameSiteNavigationStarted = async () => {
    await new Promise(resolve => setTimeout(resolve, 150));
    const updatedTab = await chrome.tabs.get(tabId);
    if (!updatedTab?.url || updatedTab.url === tab.url) return false;
    if (new URL(updatedTab.url).origin !== new URL(tab.url).origin) {
      throw new Error("The click navigated away from this site. doit stopped before continuing.");
    }
    return true;
  };
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId },
      func: async (labelToMatch, kindToMatch, hrefToMatch, roleToMatch, scopeToMatch, contextToMatch, taskId, guide, speed, noteText, allowReview) => {
        const checkCanceled = () => {
          if (taskId && globalThis.doitCanceledClick === taskId) throw new Error("Task stopped.");
        };
        checkCanceled();
        globalThis.doitDismissGuide?.();
        const visible = element => {
          const style = getComputedStyle(element);
          return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
        };
        const queryAcrossOpenShadowRoots = selector => {
          const matches = [];
          const roots = [document];
          for (let index = 0; index < roots.length; index += 1) {
            const root = roots[index];
            matches.push(...root.querySelectorAll(selector));
            for (const element of root.querySelectorAll("*")) {
              if (element.shadowRoot) roots.push(element.shadowRoot);
            }
          }
          return matches;
        };
        const accessibleName = element => {
          const labelledBy = (element.getAttribute("aria-labelledby") || "")
            .split(/\s+/)
            .map(id => document.getElementById(id)?.innerText || "")
            .join(" ");
          return (labelledBy
            || element.getAttribute("aria-label")
            || element.title
            || element.innerText
            || element.textContent
            || "")
            .replace(/\s+/g, " ").trim().slice(0, 160);
        };
        const semanticRole = element => element.getAttribute("role")
          || (element.tagName === "A" ? "link" : ["BUTTON", "SUMMARY"].includes(element.tagName) ? "button" : "");
        const semanticScope = element => {
          const landmark = element.closest('nav, [role="navigation"], [role="tablist"], [role="toolbar"], main, [role="main"], aside, [role="complementary"], [role="region"]');
          if (!landmark) return "page";
          const role = landmark.getAttribute("role")
            || (landmark.tagName === "NAV" ? "navigation" : landmark.tagName === "MAIN" ? "main" : landmark.tagName === "ASIDE" ? "complementary" : "region");
          const name = landmark.getAttribute("aria-label")
            || landmark.title
            || (landmark.getAttribute("aria-labelledby") || "")
              .split(/\s+/)
              .map(id => document.getElementById(id)?.innerText || "")
              .join(" ");
          return `${role}${name ? `: ${name.replace(/\s+/g, " ").trim().slice(0, 100)}` : ""}`;
        };
        const semanticContext = (element, label) => {
          const container = element.closest('[role="row"], tr, [role="listitem"], li, [role="article"]');
          if (!container) return "";
          return (container.innerText || "")
            .replace(label, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 180);
        };
        const never = /delete|remove|log ?out|sign ?out|buy now|place order|checkout|payment|cancel|reset|revoke|disable|unsubscribe/i;
        const review = /submit|send|save|create|confirm/i;
        const unsafe = /delete|remove|log ?out|sign ?out|buy now|place order|checkout|payment|submit|send|save|create|confirm|cancel|reset|revoke|disable|unsubscribe/i;
        const isUnsafeLink = (label, href) => {
          const { pathname } = new URL(href, location.href);
          return /(?:^|[\/_-])(?:delete|remove|log-?out|sign-?out|checkout|unsubscribe|cancel|revoke|deactivate)(?:$|[\/_.-])/i.test(pathname)
            || /^(?:delete|remove|log ?out|sign ?out|unsubscribe|cancel|revoke|disable|deactivate|buy now|place order|checkout)\b/i.test(label)
            || (label.split(" ").length <= 4 && unsafe.test(label));
        };
        const describeAction = element => {
          const role = semanticRole(element);
          if (role !== roleToMatch) return null;
          const label = accessibleName(element);
          if (label !== labelToMatch) return null;
          const linkHref = element.tagName === "A" ? element.href : element.getAttribute("href");
          const isSameSiteLink = (element.tagName === "A" || role === "link")
            && !!linkHref
            && !element.hasAttribute("download")
            && (!element.target || ["_self", "_blank"].includes(element.target))
            && (() => {
              try {
                const destination = new URL(linkHref, location.href);
                return ["http:", "https:"].includes(destination.protocol) && destination.origin === location.origin;
              } catch {
                return false;
              }
            })();
          const form = element.form || element.closest("form");
          const isControl = element.tagName === "BUTTON"
            || element.tagName === "SUMMARY"
            || ["button", "tab", "menuitem", "menuitemcheckbox", "option", "radio", "checkbox", "switch", "combobox"].includes(role)
            || (element.tabIndex === 0 && element.hasAttribute("aria-label"));
          if (!visible(element)
            || element.disabled
            || element.getAttribute("aria-disabled") === "true"
            || (form && !globalThis.doitPage?.allowsFormControl(form, element))
            || (element.tagName === "A" && !isSameSiteLink)
            || (role === "link" && !isSameSiteLink)
            || !label
            || (isSameSiteLink ? isUnsafeLink(label, linkHref)
              : never.test(label) || (!allowReview && (review.test(label)
                || (["checkbox", "switch"].includes(role) && globalThis.doitPage?.consent.test(label)))))
            || (/\bpurchase\b/i.test(label) && !/\bcategory\b/i.test(label))
            || (!isSameSiteLink && !isControl)) return null;
          return {
            element,
            label,
            role,
            scope: semanticScope(element),
            context: semanticContext(element, label),
            kind: isSameSiteLink ? "same-site-link" : "control",
            href: isSameSiteLink ? new URL(linkHref, location.href).href : "",
          };
        };
        // A link is identified by its destination. The text around it, such as a
        // live viewer count, can change without making it a different link.
        const isLink = kindToMatch === "same-site-link";
        const matchesTarget = action => action && action.scope === scopeToMatch
          && (isLink || action.context === contextToMatch)
          && action.kind === kindToMatch
          && action.href === hrefToMatch;
        // Even a duplicate beyond the snapshot limit makes a live click ambiguous.
        const matches = queryAcrossOpenShadowRoots('a[href], [role="link"][href], button, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="option"], [role="radio"], [role="checkbox"], [role="switch"], [role="combobox"], summary, [tabindex="0"][aria-label]')
          .map(describeAction)
          .filter(matchesTarget);
        if (matches.length === 0) throw new Error("That control changed or disappeared. Inspect the page again.");
        if (matches.length > 1 && !isLink) throw new Error("Multiple identical controls match; I won't guess which one to click.");
        let { element: target, label } = matches[0];

        const canHit = rect => {
          if (rect.width <= 0 || rect.height <= 0) return false;
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          let hit = document.elementFromPoint(x, y);
          while (hit?.shadowRoot && hit !== target && !target.contains(hit)) {
            const next = hit.shadowRoot.elementFromPoint(x, y);
            if (next === hit) return false;
            hit = next;
          }
          return hit && (hit === target || target.contains(hit));
        };
        // Several links can share a name and destination. Use one that is in reach.
        for (const match of matches) {
          target = match.element;
          if (canHit(target.getBoundingClientRect())) break;
          target.scrollIntoView({ behavior: "instant", block: "center" });
          if (canHit(target.getBoundingClientRect())) break;
        }
        const createCaption = text => {
          // A closed root hides the note from page scripts and page styles.
          const host = document.createElement("div");
          const caption = document.createElement("div");
          caption.textContent = text;
          caption.style.cssText = "box-sizing:border-box;width:max-content;max-width:min(280px,calc(100vw - 24px));padding:7px 11px;border-radius:10px;background:#17181a;color:#f4f5f4;font:500 13px/1.45 system-ui,sans-serif;text-align:left;overflow-wrap:anywhere;box-shadow:0 4px 14px rgba(0,0,0,.35);";
          host.attachShadow({ mode: "closed" }).append(caption);
          host.style.cssText = "position:fixed;top:0;left:0;pointer-events:none;";
          return host;
        };
        const verifyTarget = () => {
          checkCanceled();
          if (!matchesTarget(describeAction(target))) {
            throw new Error("The target changed. Inspect the page again.");
          }
          if (!canHit(target.getBoundingClientRect())) {
            throw new Error("Another element covers the selected control; I did not click.");
          }
        };
        verifyTarget();
        if (guide) {
          // Keep the marker out of hit testing and never alter the target itself.
          const marker = document.createElement("div");
          marker.setAttribute("aria-hidden", "true");
          marker.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;border-radius:6px;box-shadow:0 0 0 3px #d8f36c,0 0 0 5px #075c44,0 0 0 7px white;";
          const pointer = globalThis.doitPointer.arrow();
          pointer.style.position = "absolute";
          marker.append(pointer);
          const caption = noteText ? createCaption(noteText) : null;
          if (caption) marker.append(caption);
          const position = () => {
            const rect = target.getBoundingClientRect();
            if (!matchesTarget(describeAction(target)) || !canHit(rect)) return dismiss();
            Object.assign(marker.style, {
              left: `${rect.left}px`, top: `${rect.top}px`,
              width: `${rect.width}px`, height: `${rect.height}px`,
            });
            pointer.style.transform = `translate(${rect.width * 0.8}px, ${rect.height * 0.8}px)`;
            if (caption) {
              const size = caption.getBoundingClientRect();
              const below = rect.bottom + 40 + size.height < innerHeight;
              caption.style.left = `${Math.max(12, Math.min(rect.left, innerWidth - size.width - 12))}px`;
              caption.style.top = `${below ? rect.bottom + 34 : Math.max(12, rect.top - size.height - 14)}px`;
            }
          };
          const onKey = event => { if (event.key === "Escape") dismiss(); };
          const dismiss = () => {
            clearTimeout(timeout);
            clearInterval(track);
            document.removeEventListener("click", dismiss, true);
            document.removeEventListener("keydown", onKey, true);
            document.removeEventListener("scroll", position, true);
            marker.remove();
            delete globalThis.doitDismissGuide;
          };
          const timeout = setTimeout(dismiss, 10000);
          const track = setInterval(position, 250);
          globalThis.doitDismissGuide = dismiss;
          document.addEventListener("click", dismiss, true);
          document.addEventListener("keydown", onKey, true);
          document.addEventListener("scroll", position, true);
          document.documentElement.append(marker);
          position();
          return { ok: true, label };
        }
        return globalThis.doitPointer.act(target, { runId: taskId, speed }, () => {
          verifyTarget();
          // Keep results that normally open a new tab in this one, where doit can follow.
          const newTab = isLink && target.target === "_blank";
          if (newTab) target.target = "_self";
          try {
            target.click();
          } finally {
            if (newTab) target.target = "_blank";
          }
          return { ok: true, label };
        });
      },
      args: [expectedLabel, expectedKind, expectedHref, expectedRole, expectedScope, expectedContext, runId, pointOnly, actionSpeed, typeof note === "string" ? note.slice(0, 240) : "", approved || pointOnly],
    });
  } catch (error) {
    if (!pointOnly && await sameSiteNavigationStarted()) return { ok: true, label: expectedLabel, navigated: true };
    throw error;
  }
  const result = results?.[0];
  if (result?.result?.ok) return result.result;
  if (pointOnly) throw new Error("Could not highlight this control. Inspect the page again.");
  if (await sameSiteNavigationStarted()) return { ok: true, label: expectedLabel, navigated: true };
  throw new Error("The page did not confirm the click. Inspect it before trying again.");
}

async function askModel({ task, page, history = [], earlier = [], connectionId, guideMode = false }, signal) {
  if (!task?.trim()) throw new Error("Enter a task first.");
  if (!page?.url || typeof page.text !== "string") throw new Error("Page content is missing.");

  const [connection, session] = await Promise.all([
    getModelConnection(connectionId),
    chrome.storage.session.get("doitPageConsent"),
  ]);
  if (session.doitPageConsent === false) throw new Error("Page content access is off. Turn it back on in Settings to continue.");

  const prompt = modelContext({ task, page, history, earlier, guideMode }, connection.name);
  return requestProposal(connection, prompt, signal);
}

function parseProposal(content) {
  let proposal;
  try {
    proposal = JSON.parse(content);
  } catch {
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("The model did not return a valid action. Try again or use a model with reliable JSON output.");
    try {
      proposal = JSON.parse(match[0]);
    } catch {
      throw new Error("The model returned malformed JSON. Try again.");
    }
  }

  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) {
    throw new Error("The model did not return an action object. Try again.");
  }

  for (let depth = 0; depth < 3; depth += 1) {
    const wrapperKey = ["proposal", "result", "output", "action", "target", "element"]
      .find(key => proposal[key] && typeof proposal[key] === "object" && !Array.isArray(proposal[key]));
    if (wrapperKey) {
      const wrapper = proposal[wrapperKey];
      const outer = { ...proposal };
      delete outer[wrapperKey];
      proposal = { ...outer, ...wrapper };
      continue;
    }
    const parameters = proposal.parameters ?? proposal.args;
    if (parameters && typeof parameters === "object" && !Array.isArray(parameters)) {
      proposal = { ...proposal, ...parameters };
    }
    break;
  }

  const rawType = [proposal.type, proposal.action_type, proposal.action]
    .find(value => typeof value === "string" && value.trim());
  const type = typeof rawType === "string"
    ? rawType.trim().replace(/([a-z])([A-Z])/g, "$1_$2").replace(/[\s-]+/g, "_").toLowerCase()
    : "";
  const normalizeIndex = value => {
    if (Number.isSafeInteger(value) && value >= 0) return value;
    if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) {
      const parsed = Number(value);
      if (Number.isSafeInteger(parsed)) return parsed;
    }
    return null;
  };
  const reason = typeof proposal.reason === "string" && proposal.reason.trim()
    ? proposal.reason
    : typeof proposal.explanation === "string" && proposal.explanation.trim()
      ? proposal.explanation
      : "This is the next safe step for your request.";
  if (type === "open_link") {
    throw new Error("Direct link actions are disabled. Choose a listed same-site item with click_element instead.");
  }
  if (type === "answer" && typeof proposal.answer === "string") return { ...proposal, type };
  if (["click_element", "click", "click_link", "click_button", "click_interaction"].includes(type)) {
    const targetName = proposal.targetName
      ?? proposal.target_name
      ?? proposal.targetLabel
      ?? proposal.target_label
      ?? proposal.accessibleName
      ?? proposal.accessible_name
      ?? proposal.label
      ?? proposal.name
      ?? (typeof proposal.target === "string" ? proposal.target : undefined);
    const targetRole = proposal.targetRole ?? proposal.target_role ?? proposal.role;
    if (typeof targetName === "string" && targetName.trim()) {
      return {
        ...proposal,
        type: "click_element",
        targetName: targetName.trim(),
        targetRole: typeof targetRole === "string" ? targetRole.trim().toLowerCase() : "",
        targetScope: typeof (proposal.targetScope ?? proposal.target_scope) === "string"
          ? (proposal.targetScope ?? proposal.target_scope).trim()
          : typeof proposal.scope === "string"
            ? proposal.scope.trim()
          : "",
        targetContext: typeof (proposal.targetContext ?? proposal.target_context) === "string"
          ? (proposal.targetContext ?? proposal.target_context).trim()
          : typeof (proposal.context ?? proposal.rowContext ?? proposal.row_context) === "string"
            ? (proposal.context ?? proposal.rowContext ?? proposal.row_context).trim()
          : "",
        reason,
      };
    }
    const elementIndex = normalizeIndex(proposal.elementIndex ?? proposal.element_index ?? proposal.targetIndex ?? proposal.target_index ?? proposal.index);
    if (elementIndex !== null) {
      return { ...proposal, type: "click_element", elementIndex, reason };
    }
    throw new Error("The model returned an incomplete click action. It must include an exact target name and role, or a uniquely identifying exact target name. No page action was taken.");
  }
  if (type === "scroll" && ["up", "down"].includes(proposal.direction)) {
    return { ...proposal, type, reason };
  }
  if (type === "search") {
    const fieldIndex = normalizeIndex(proposal.fieldIndex ?? proposal.field_index);
    const value = proposal.value ?? proposal.query ?? proposal.search_query;
    if (fieldIndex !== null && typeof value === "string" && value.length <= 500) {
      return { ...proposal, type, fieldIndex, value, reason };
    }
    throw new Error("The model returned an incomplete search action. It must provide a valid field index and search text, or answer directly. No page action was taken.");
  }
  if (type === "fill_field") {
    const fieldIndex = normalizeIndex(proposal.fieldIndex ?? proposal.field_index);
    const value = proposal.value ?? proposal.input_value;
    if (fieldIndex !== null && typeof value === "string" && value.length <= 2000) {
      return { ...proposal, type, fieldIndex, value, reason };
    }
  }
  if (type === "fill_form") {
    const items = [proposal.fields, proposal.values, proposal.entries].find(Array.isArray) || [];
    const fields = items.map(item => ({
      fieldIndex: normalizeIndex(item?.fieldIndex ?? item?.field_index ?? item?.index),
      value: ["string", "number", "boolean"].includes(typeof item?.value) ? String(item.value) : null,
    }));
    if (fields.length && fields.length <= 40 && fields.every(item =>
      item.fieldIndex !== null && item.value !== null && item.value.length <= 2000)) {
      return { ...proposal, type, fields, reason };
    }
    throw new Error("The model returned an incomplete form step. No field was changed. Try again.");
  }
  if (type === "submit_form") {
    const formIndex = normalizeIndex(proposal.formIndex ?? proposal.form_index);
    if (formIndex !== null) return { ...proposal, type, formIndex, reason };
  }
  if (!type) {
    if (typeof proposal.answer === "string") return { ...proposal, type: "answer" };
    if (typeof proposal.response === "string") return { ...proposal, type: "answer", answer: proposal.response };
    const inventoryKeys = new Set(["data", "fields", "forms", "interactions", "links"]);
    if (Object.keys(proposal).some(key => inventoryKeys.has(key.toLowerCase()))) {
      throw new Error("The model returned page-control data instead of an answer. Try again or use a model with reliable JSON-schema output.");
    }
    const ignoredKeys = new Set(["action", "actions", "action_type", "args", "command", "function_call", "instructions", "parameters", "tool_calls", "type"]);
    const describeValue = (value, depth = 0) => {
      if (typeof value === "string") return value.trim();
      if (typeof value === "number" || typeof value === "boolean") return String(value);
      if (Array.isArray(value)) {
        return value.slice(0, 8).map(item => describeValue(item, depth + 1)).filter(Boolean).join("; ");
      }
      if (value && typeof value === "object" && depth < 2) {
        return Object.entries(value)
          .filter(([key]) => !ignoredKeys.has(key.toLowerCase()))
          .slice(0, 10)
          .map(([key, item]) => {
            const text = describeValue(item, depth + 1);
            return text ? `${key.replace(/[_-]+/g, " ")}: ${text}` : "";
          })
          .filter(Boolean)
          .join(", ");
      }
      return "";
    };
    const summary = Object.entries(proposal)
      .filter(([key]) => !ignoredKeys.has(key.toLowerCase()))
      .slice(0, 20)
      .map(([key, value]) => {
        const text = describeValue(value);
        return text ? `${key.replace(/[_-]+/g, " ")}: ${text}` : "";
      })
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000);
    if (summary) return { type: "answer", answer: summary };
  }
  const received = type
    ? `type "${type.slice(0, 60)}"`
    : `fields ${Object.keys(proposal).slice(0, 8).join(", ") || "(none)"}`;
  throw new Error(`The model proposed an unsupported action (${received}). Use answer, click_element, scroll, search, fill_field, fill_form, or submit_form.`);
}

async function scrollPage(tabId, direction, signal) {
  const tab = await getWebTab(tabId);
  await requireSiteAccess(tab.url);
  signal?.throwIfAborted();
  if (!["up", "down"].includes(direction)) throw new Error("Unsupported scroll direction.");
  await chrome.scripting.executeScript({ target: { tabId }, files: ["page-pointer.js"] });
  signal?.throwIfAborted();
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async scrollDirection => {
      const top = (scrollDirection === "down" ? 1 : -1) * Math.max(400, window.innerHeight * 0.75);
      const root = document.scrollingElement;
      // At either boundary there is no motion and thus no scrollend event.
      if (root && (top < 0 ? root.scrollTop <= 0 : root.scrollTop + root.clientHeight >= root.scrollHeight)) {
        return { ok: true, moved: false };
      }
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
        window.scrollBy({ top, behavior: "instant" });
        return { ok: true };
      }
      const pointer = globalThis.doitPointer.arrow();
      document.documentElement.append(pointer);
      try {
        pointer.style.transform = `translate(${innerWidth / 2}px, ${top < 0 ? 16 : innerHeight - 48}px)`;
        await new Promise(resolve => {
          const finish = () => {
            clearTimeout(timeout);
            document.removeEventListener("scrollend", finish);
            resolve();
          };
          const timeout = setTimeout(finish, 900);
          document.addEventListener("scrollend", finish);
          window.scrollBy({ top, behavior: "smooth" });
        });
      } finally {
        pointer.remove();
      }
      return { ok: true };
    },
    args: [direction],
  });
  return { ok: true, moved: result?.result?.moved !== false };
}
