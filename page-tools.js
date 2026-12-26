// Injected into the page's isolated world. Reading, filling and submitting all
// use this one definition of which forms and fields doit may touch.
globalThis.doitPage = (() => {
  const MAX_FORMS = 30;
  const MAX_FIELDS = 80;
  const TEXT_TYPES = ["text", "search", "email", "url", "tel", "number", "date", "datetime-local", "month", "week", "time"];
  const RICH_TEXT = '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';
  const sensitive = /password|passcode|secret|api[\s_-]?key|token|credential|one[\s_-]?time|verification[\s_-]?code|security[\s_-]?code|cvv|card number|credit[\s_-]?card|debit[\s_-]?card|bank account|routing number|(?:^|\s)cc-/i;
  const restricted = /\b(?:purchase|buy|place order|checkout|payment|billing|transfer|donate|tip|delete|remove|log ?in|log ?out|sign ?in|sign ?out|sign ?up|register|account|unsubscribe|revoke|disable|deactivate)s?\b|\bcancel (?:my |your |the |this )?(?:order|subscription|booking|membership|plan|reservation)\b/i;
  // Only the user can agree to something.
  const consent = /\b(?:agree|accept|consent|terms|privacy policy|authori[sz]e|certify|declare|acknowledge)\b/i;

  const clean = value => String(value || "").replace(/\s+/g, " ").trim();
  const visible = element => {
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  };
  const findRoots = () => {
    const roots = [document];
    for (const root of roots) {
      for (const element of root.querySelectorAll("*")) {
        if (element.shadowRoot) roots.push(element.shadowRoot);
      }
    }
    return roots;
  };
  function* query(roots, selector) {
    for (const root of roots) yield* root.querySelectorAll(selector);
  }

  const labelText = field => {
    const text = [...(field.labels || [])].map(item => item.innerText).join(" ");
    // A label wrapped around a menu also contains every choice in it.
    return clean(field.tagName === "SELECT" && field.innerText ? text.replace(field.innerText, " ") : text);
  };
  const labelledBy = element => clean((element.getAttribute("aria-labelledby") || "").split(/\s+/)
    .map(id => (id && document.getElementById(id)?.innerText) || "").join(" "));
  // Older layouts put the label in a neighboring cell or line.
  const nearbyText = field => {
    let parent = field.parentElement;
    for (let depth = 0; parent && depth < 3; depth += 1, parent = parent.parentElement) {
      // Don't use a whole section or unrelated button text as a field label.
      if (parent.matches?.("main, body, form, [role=main]") ||
        parent.querySelector?.("button, a[href], [role=button]") ||
        parent.querySelectorAll?.("input, textarea, select").length > 1) return "";
      const text = clean(parent.innerText);
      if (text) return text.length <= 80 && !field.options ? text : "";
    }
    return "";
  };
  const groupLabel = radio => {
    const group = radio.closest('[role="radiogroup"], fieldset');
    return (group && (labelledBy(group) || group.getAttribute("aria-label") || clean(group.querySelector("legend")?.innerText)))
      || radio.name;
  };
  const comboSelector = '[role="combobox"], [aria-autocomplete="list"], [aria-haspopup="listbox"], .ant-select, .ng-select, .react-select__control, .p-autocomplete, .p-dropdown';
  const comboHost = field => field.closest(".ant-select, .ng-select, .react-select__control, .p-autocomplete, .p-dropdown")
    || field.closest(comboSelector);
  const isCombo = field => {
    if (["SELECT", "TEXTAREA"].includes(field.tagName)) return false;
    if (field.tagName === "INPUT" && !["search", "text", "tel"].includes(field.type)) return false;
    // Page searches also expose an ARIA list of suggested queries.
    if (field.closest('search, [role="search"]') || /^(q|search_query)$/i.test(field.name)) return false;
    return !!(field.getAttribute("role") === "combobox" || field.getAttribute("aria-autocomplete") === "list"
      || field.getAttribute("aria-haspopup") === "listbox" || comboHost(field)
      || field.getAttribute("list") || /search.*(?:name|code).*\//i.test(field.placeholder || ""));
  };
  const comboLabel = field => {
    // A framework may put the caption several wrappers outside the real input.
    // Stop at the next group of controls instead of borrowing another label.
    let node = comboHost(field) || field;
    for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
      const prev = node.previousElementSibling;
      if (prev && !prev.querySelector("input:not([type=checkbox]), select, textarea, [role=combobox]")) {
        const label = prev.querySelector("label, .ant-form-item-label, .form-label") || prev;
        const caption = clean(label.innerText).replace(/^\*\s*|[\s*:]+$/g, "").replace(/\s+Fix$/i, "");
        if (caption && caption.length <= 60 && !label.matches("button, input, select")) return caption;
      }
      if (node.tagName === "FORM") break;
    }
    return "";
  };
  const fieldType = field => {
    if (field.tagName === "SELECT") return "select";
    if (field.tagName === "TEXTAREA") return "textarea";
    if (isCombo(field)) return "combobox";
    return field.tagName === "INPUT" ? field.type : "richtext";
  };
  const fieldLabel = (field, index) => (fieldType(field) === "radio" ? groupLabel(field)
    : labelText(field) || labelledBy(field) || (isCombo(field) && comboLabel(field)) || field.getAttribute("aria-label") || field.placeholder
      || field.getAttribute("aria-placeholder") || field.getAttribute("data-placeholder")
      || nearbyText(field) || field.name || field.id || `Field ${index + 1}`).slice(0, 160);
  const describeText = field => [
    field.name, field.id, field.getAttribute("aria-label"), field.placeholder, labelText(field),
  ].join(" ");
  const isSensitive = field => sensitive.test(`${describeText(field)} ${field.getAttribute("autocomplete") || ""}`);
  const isSearchField = field => ["text", "search"].includes(field.type) && !isCombo(field)
    && (field.type === "search"
      || field.getAttribute("role") === "searchbox"
      || /^q$/i.test(field.name)
      || /search|query/i.test(describeText(field))
      || !!field.closest('search, [role="search"]'));

  // A GET form with a single search box only looks something up. Suggestions
  // such as "Remove" or a hidden image upload do not make it a risky form.
  const isSearchForm = form => {
    if ((form.method || "get").toUpperCase() !== "GET") return false;
    const inputs = [...form.querySelectorAll("input, textarea")].filter(field => visible(field)
      && !["hidden", "submit", "button", "reset", "image", "checkbox", "radio"].includes(field.type));
    return inputs.length === 1 && isSearchField(inputs[0]);
  };
  const formText = form => {
    let text = form.innerText || "";
    // Choices such as "Billing" in a contact form's topic list are not its purpose.
    for (const field of form.querySelectorAll("input, textarea, select")) {
      if (field.tagName === "SELECT" && field.innerText) text = text.replace(field.innerText, " ");
    }
    return text;
  };
  const isEligibleForm = (form, editing = false) => {
    if ((!visible(form) && !(editing && getComputedStyle(form).display === "contents")) || form.querySelector('input[type="password"]')) return false;
    if (!isSearchForm(form)) {
      let text = formText(form);
      // Descriptive freight/invoice fields and line controls are not payment
      // or deletion requests. This exception only permits editing.
      if (editing) text = text.replace(/\bpayment\s+(?:type|mode|terms|method)|\b(?:remove|delete)\s+(?:row|line|item)\b/gi, "");
      if (restricted.test(text)) return false;
    }
    if (!["GET", "POST"].includes((form.method || "get").toUpperCase())) return false;
    if (form.target && form.target.toLowerCase() !== "_self") return false;
    if ([...form.querySelectorAll("input, textarea, select")].some(field => !(editing && field.type === "hidden") && isSensitive(field))) return false;
    try {
      return new URL(form.getAttribute("action") || form.action, location.href).origin === location.origin;
    } catch {
      return false;
    }
  };
  const take = (items, limit, accept) => {
    const kept = [];
    for (const item of items) {
      if (accept(item)) kept.push(item);
      if (kept.length === limit) break;
    }
    return kept;
  };
  const listForms = roots => take(query(roots, "form"), MAX_FORMS, isEligibleForm);
  const formOf = field => field.form || field.closest("form") || null;
  const radioGroup = radio => [...radio.getRootNode().querySelectorAll('input[type="radio"]')]
    .filter(item => item.name === radio.name && item.form === radio.form && !item.disabled);
  const listFields = (roots, forms) => {
    const editable = new Map();
    const usable = field => {
      const type = fieldType(field);
      if (![...TEXT_TYPES, "combobox", "select", "textarea", "checkbox", "radio", "richtext"].includes(type)) return false;
      const combo = type === "combobox";
      if (field.disabled || (field.readOnly && !combo) || field.getAttribute("aria-disabled") === "true") return false;
      if (combo && field.closest('[aria-disabled="true"], .ant-select-disabled, .ng-select-disabled')) return false;
      const form = formOf(field);
      if (form && !forms.includes(form)) {
        if (!editable.has(form)) editable.set(form, forms.length < MAX_FORMS && isEligibleForm(form, true));
        if (!editable.get(form) || isSearchField(field)) return false;
      }
      if (type === "radio" && (!field.name || radioGroup(field)[0] !== field)) return false;
      if (type === "richtext" && field.parentElement?.closest(RICH_TEXT)) return false;
      const choice = type === "checkbox" || type === "radio";
      if (!visible(field) && !(choice && [...(field.labels || [])].some(visible))
        && !(combo && comboHost(field) && visible(comboHost(field)))) return false;
      return !isSensitive(field);
    };
    function* candidates() {
      yield* query(roots, "input, textarea, select");
      for (const root of roots) {
        if (!root.querySelector) continue;
        for (const node of root.querySelectorAll(comboSelector)) {
          if (node.matches("input, textarea, select") || !isCombo(node) || node.querySelector("input:not([type=hidden]), select, [role=combobox]")) continue;
          yield node;
        }
      }
      yield* query(roots, RICH_TEXT);
    }
    return take(candidates(), MAX_FIELDS, usable);
  };

  const optionsOf = field => {
    const type = fieldType(field);
    if (type === "radio") {
      return radioGroup(field).map(item => ({ label: (labelText(item) || item.getAttribute("aria-label") || item.value).slice(0, 100), value: item.value }));
    }
    return type !== "select" ? [] : [...field.options].filter(option => !option.disabled)
      .map(option => ({ label: clean(option.label || option.textContent).slice(0, 100), value: option.value }));
  };
  const placeholder = field => field.placeholder || field.getAttribute("aria-placeholder")
    || comboHost(field)?.querySelector?.(".ant-select-selection-placeholder, .ng-placeholder, .react-select__placeholder, .p-placeholder")?.innerText;
  const readField = field => {
    const type = fieldType(field);
    if (type === "combobox") {
      const host = comboHost(field) || field;
      const selected = host.querySelector?.(".ant-select-selection-item, .ng-value-label, .react-select__single-value, .p-dropdown-label, [data-selected]");
      const display = clean(selected?.innerText || field.getAttribute("aria-valuetext") || field.value || host.innerText);
      return display === clean(placeholder(field)) ? "" : display.slice(0, 200);
    }
    if (type === "select") return field.options[field.selectedIndex]?.label || "";
    if (type === "checkbox") return String(field.checked);
    if (type === "radio") {
      const chosen = radioGroup(field).find(item => item.checked);
      return chosen ? labelText(chosen) || chosen.getAttribute("aria-label") || chosen.value : "";
    }
    return (type === "richtext" ? field.innerText : field.value || "").slice(0, 200);
  };
  const describeField = (field, index, forms) => {
    const type = fieldType(field);
    const formIndex = forms.indexOf(formOf(field));
    const label = fieldLabel(field, index);
    const currentValue = readField(field);
    return {
      index, label, type, formIndex, currentValue,
      searchable: isSearchField(field),
      autoFill: formIndex >= 0,
      options: optionsOf(field).slice(0, 60),
      required: !!field.required || field.getAttribute("aria-required") === "true",
      filled: type === "checkbox" ? field.checked : type === "select" ? !!field.value : !!currentValue.trim(),
      hint: clean(placeholder(field) || field.getAttribute("aria-describedby")
        ?.split(/\s+/).map(id => document.getElementById(id)?.innerText || "").join(" ")).slice(0, 100),
      userOnly: type === "checkbox" && consent.test(label),
    };
  };

  const writeField = (field, value) => {
    const type = fieldType(field);
    if (type === "checkbox") {
      if (consent.test(fieldLabel(field, 0))) throw new Error("Only you can agree to this.");
      if (field.checked !== (value === "true")) field.click();
      if (field.checked !== (value === "true")) throw new Error("The checkbox did not change.");
      return;
    }
    if (type === "radio") {
      const choice = radioGroup(field).find(item => item.value === value);
      if (!choice) throw new Error("That choice is not available.");
      if (!choice.checked) choice.click();
      if (!choice.checked) throw new Error("The choice was not accepted.");
      return;
    }
    field.focus();
    if (type === "richtext") {
      // Editors keep their own state, so use the browser's editing command.
      getSelection().selectAllChildren(field);
      document.execCommand("insertText", false, value);
      if (clean(field.innerText) !== clean(value)) throw new Error("The text box did not accept the text.");
      return;
    }
    if (type === "select" && ![...field.options].some(option => !option.disabled && option.value === value)) {
      throw new Error("The requested option is not available in that field.");
    }
    const prototype = type === "textarea" ? HTMLTextAreaElement.prototype
      : type === "select" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    // Frameworks override the value property on the element itself.
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(field, value);
    if (field.value !== value && field.value.replace(/\r\n/g, "\n") !== value.replace(/\r\n/g, "\n")) {
      throw new Error("The field did not accept the requested value.");
    }
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const isSubmitButton = element => ["BUTTON", "INPUT"].includes(element.tagName)
    && ["submit", "image", "reset"].includes(element.type);
  // "Next" or "Add another" inside an ordinary form is safe. Submitting is separate.
  const allowsFormControl = (form, element) => !isSubmitButton(element) && isEligibleForm(form);
  const invalidFields = form => form.noValidate ? [] : [...form.elements]
    .filter(field => field.willValidate && !field.checkValidity())
    .map((field, index) => `${fieldLabel(field, index)}: ${clean(field.validationMessage)}`.slice(0, 200)).slice(0, 10);
  const submitButton = form => {
    const buttons = [...form.elements].filter(item => isSubmitButton(item) && item.type === "submit" && !item.disabled && visible(item));
    const [button] = buttons;
    return buttons.length === 1 && !button.hasAttribute("formaction") && !button.hasAttribute("formtarget") ? button : undefined;
  };
  // Filling one field can add or remove others, so fall back to a unique label.
  const locateField = (fields, index, label) => {
    if (fields[index] && fieldLabel(fields[index], index) === label) return fields[index];
    const named = fields.filter((field, position) => fieldLabel(field, position) === label);
    return named.length === 1 ? named[0] : null;
  };

  const editField = (index, label, value, motion, perform) => {
    const resolve = () => {
      const roots = findRoots();
      const forms = listForms(roots);
      const field = locateField(listFields(roots, forms), index, label);
      if (!field) throw new Error("The field is no longer on the page.");
      const type = fieldType(field);
      let target = field;
      if (type === "combobox") target = comboHost(field) || field;
      if (type === "radio") {
        target = radioGroup(field).find(item => item.value === value);
        if (!target) throw new Error("That choice is not available.");
      }
      if (["radio", "checkbox"].includes(type) && (!visible(target) || target.getBoundingClientRect().width < 3)) {
        target = [...(target.labels || [])].find(visible) || target;
      }
      return { field, forms, type, target };
    };
    const { field, type, target } = resolve();
    // Center offscreen fields clear of sticky headers and form footers.
    const rect = target.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > innerHeight || rect.left < 0 || rect.right > innerWidth
      || !target.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) {
      target.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" });
    }
    return globalThis.doitPointer.act(target, { ...motion, field: true }, () => {
      // Scrolling and the glide can trigger a re-render, or disable the field.
      const live = resolve();
      if (live.field !== field || live.type !== type || live.target !== target) throw new Error("The field changed.");
      return perform(field, live.forms);
    });
  };

  return {
    visible, findRoots, query, consent, listForms, listFields, describeField, isSearchField, fieldType, comboHost, readField,
    editField, writeField, allowsFormControl, invalidFields, submitButton, locateField,
  };
})();
