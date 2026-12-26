// Runs in the tab's isolated world. A lookup is a field editor, even when
// its input says "Search". Never press Enter or submit its surrounding form.
globalThis.doitChooseOption = async (field, value, motion) => {
  const { runId } = motion;
  const tools = globalThis.doitPage;
  const match = globalThis.doitMatch;
  const host = tools.comboHost(field) || field;
  const root = host.getRootNode();
  const start = globalThis.doitUserInput?.count;
  const guard = () => {
    if (runId && globalThis.doitCanceledClick === runId) throw new Error("Task stopped.");
    if (globalThis.doitUserInput?.count !== start) throw new Error("You took over the page.");
    if (!host.isConnected || !field.isConnected) throw new Error("The dropdown changed.");
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const mouse = (node, type) => node.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
  const interactive = node => tools.visible(node) && node.getBoundingClientRect().height > 0;
  const listSelector = '[role="listbox"], .ant-select-dropdown, .ng-dropdown-panel, .p-dropdown-panel, .p-autocomplete-panel, .react-select__menu';
  const itemSelector = '[role="option"], .ant-select-item-option, .ng-option, .p-dropdown-item, .p-autocomplete-item, .react-select__option, .dropdown-item';
  const lists = () => [...new Set([root, document])].flatMap(scope => [...scope.querySelectorAll(listSelector)])
    .filter(node => interactive(node) && !node.closest('[aria-hidden="true"]'));
  const existing = new Set(lists());
  const listFor = () => {
    const ids = [field, host].flatMap(node => ["aria-controls", "aria-owns"].map(attr => node.getAttribute(attr) || ""));
    for (const id of ids.join(" ").split(/\s+/).filter(Boolean)) {
      const target = root.getElementById(id) || document.getElementById(id);
      // Virtualized Ant menus keep a second, invisible accessibility list.
      const list = target?.closest(".ant-select-dropdown") || target;
      if (list && interactive(list)) return list;
    }
    const local = host.querySelector(listSelector);
    if (local && interactive(local)) return local;
    const opened = lists().filter(item => !existing.has(item));
    const outer = opened.filter(item => !opened.some(other => other !== item && other.contains(item)));
    return outer.length === 1 ? outer[0] : null;
  };
  const options = () => {
    const list = listFor();
    if (!list || list.getAttribute("aria-busy") === "true") return [];
    const selector = list.matches(".ant-select-dropdown") ? ".ant-select-item-option" : itemSelector;
    return [...list.querySelectorAll(selector)].filter(node => interactive(node)
      && !node.closest('[aria-disabled="true"], [aria-hidden="true"], [disabled], .ant-select-item-option-disabled, .ng-option-disabled'))
      .map(node => ({ node, label: (node.innerText || node.getAttribute("aria-label") || "").trim().slice(0, 250) }))
      .filter(item => item.label && !/^(?:[+]|create\b|add\b|loading\b|no (?:results|data|matches|options)\b)/i.test(item.label));
  };
  const type = (input, text) => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  };

  guard();
  if (!value.trim() || value.length > 200) throw new Error("Enter a short name or code.");
  if (field.list) {
    const items = [...field.list.options].filter(item => !item.disabled).map(node => ({ node, label: node.label || node.value }));
    const chosen = match.choose(items, value, { words: true });
    if (!chosen) throw new Error("No unique matching option.");
    type(field, chosen.node.value);
    field.dispatchEvent(new Event("change", { bubbles: true }));
    return chosen.node.value;
  }
  const trigger = host.querySelector(".ant-select-selector, .ng-select-container") || field;
  if (field.getAttribute("aria-expanded") !== "true" && !listFor()) {
    mouse(trigger, "mousedown");
    field.focus();
    mouse(trigger, "mouseup");
    if (field.getAttribute("aria-expanded") !== "true" && !listFor()) trigger.click();
  }
  await wait(35);
  guard();
  const editor = field.tagName === "INPUT" ? field : host.querySelector('input:not([type="hidden"])');
  const editable = editor && !editor.readOnly && !editor.disabled && ["text", "search", "tel"].includes(editor.type);
  const queries = [value.trim()];
  // An exact server filter can hide a typo. Retry a shorter prefix once,
  // still ranking every candidate against the complete original name.
  if (editable && /^\p{L}{6,}$/u.test(queries[0])) queries.push(queries[0].slice(0, 3));
  let candidates = [];
  for (const query of queries) {
    guard();
    if (editable) type(editor, query);
    let previous = "";
    let stable = 0;
    for (let attempt = 0; attempt < 24; attempt++) {
      await wait(75);
      guard();
      candidates = options();
      if (!candidates.length && queries.length > 1 && query === queries[0] && attempt >= 7
        && listFor()?.querySelector(".ant-empty, .ng-option-disabled, .no-results")) break;
      const signature = candidates.map(item => item.label).join("\n");
      stable = signature && previous === signature ? stable + 1 : 0;
      previous = signature;
      if (stable < 1) continue;
      const chosen = match.choose(candidates, value, { words: true });
      if (!chosen) continue;
      if (editable && match.normalize(chosen.label) !== match.normalize(value) && attempt < 5) continue;
      guard();
      chosen.node.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" });
      const selected = await globalThis.doitPointer.act(chosen.node, motion, () => {
        guard();
        const live = match.choose(options(), value, { words: true });
        if (live?.node !== chosen.node || live.label !== chosen.label) return false;
        mouse(chosen.node, "mousedown");
        mouse(chosen.node, "mouseup");
        chosen.node.click();
        return true;
      });
      if (!selected) continue;
      await wait(80);
      return chosen.label;
    }
    if (candidates.length) break;
  }
  const examples = candidates.slice(0, 3).map(item => item.label.slice(0, 65));
  throw new Error(examples.length ? "Which option did you mean? " + examples.join(" / ") : "No matching options appeared.");
};
