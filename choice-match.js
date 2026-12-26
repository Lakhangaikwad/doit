// Shared by native selection, the command window and live dropdowns.
// Keep identifiers exact. A typo may change letters, never a code or amount.
globalThis.doitMatch = (() => {
  const normalize = text => String(text ?? "").normalize("NFKC").toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

  // Edit distance including a transposition of adjacent letters.
  function distance(a, b) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > 2 || a.length > 80 || b.length > 80) return Infinity;
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    let above;
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) {
        row[j] = Math.min(row[j-1] + 1, previous[j] + 1, previous[j-1] + Number(a[i-1] !== b[j-1]));
        if (i > 1 && j > 1 && a[i-1] === b[j-2] && a[i-2] === b[j-1]) {
          row[j] = Math.min(row[j], above[j-2] + 1);
        }
      }
      above = previous;
      previous = row;
    }
    return previous[b.length];
  }

  function choose(items, text, { words = false } = {}) {
    const wanted = normalize(text);
    if (!wanted) return null;
    const exact = items.filter(item => normalize(item.label) === wanted);
    if (exact.length) return exact.length === 1 ? exact[0] : null;
    if (wanted.length < 4 || /\p{N}/u.test(wanted)) return null;
    const size = wanted.split(" ").length;
    const limit = wanted.length >= 8 ? 2 : 1;
    let best = Infinity;
    let match = null;
    for (const item of items) {
      const label = normalize(item.label);
      const parts = label.split(" ");
      // Result rows often include a city and a customer code after the name.
      let score = Infinity;
      for (let i = 0; i <= (words ? parts.length - size : 0); i++) {
        const candidate = words ? parts.slice(i, i + size).join(" ") : label;
        if (!/\p{N}/u.test(candidate)) score = Math.min(score, distance(wanted, candidate));
      }
      if (score > limit || score > best) continue;
      match = score === best ? null : item;
      best = score;
    }
    return match;
  }

  // Handle a single, explicit field assignment without waiting for a model.
  // A longer instruction stays intact for the model to process.
  function assignment(task, fields) {
    let request = task.trim().replace(/^(?:please|कृपया)\s+/i, "").replace(/[.!।]$/, "");
    // Match only a complete command. Preserve the spoken name and codes.
    const mixed = /^(.+?)(?:\s+(?:mein|me|madhe|में)|\s*(?:मध्ये|मधे))\s+(.+?)\s+(?:select|सेलेक्ट|सिलेक्ट|निवड)\s+(?:karo|kar|kara|करो|करा|कर|करें)$/i.exec(request);
    if (mixed) {
      if (/(?:^|\s)(?:नहीं|नको|मत|आणि|और|nahi|mat|nako|aur|ani)(?:\s|$)/i.test(request)) return null;
      const field = mixed[1].trim().replace(/^(?:कन्साइनर|कंसाइनर|कन्सायनर)$/, "Consignor")
        .replace(/^(?:कन्साइनी|कंसाइनी|कन्सायनी)$/, "Consignee");
      request = `select ${field} ${mixed[2]}`;
    }
    const [verb] = request.split(/\s+/);
    const verbs = ["select", "choose", "pick", "set", "fill"].map(label => ({ label }));
    if (!choose(verbs, verb) || /\b(?:and|then|also|except|instead|not|or|submit|save)\b|[;,\n]/i.test(request)) return null;
    const body = request.slice(verb.length).trim();
    const targets = fields.filter(field => ["combobox", "select", "radio"].includes(field.type) && !field.userOnly);
    const reversed = body.match(/^(.+?)\s+(?:as|for|in|from)\s+(?:the\s+)?(.+)$/i);
    let field = reversed && choose(targets, reversed[2]);
    let value = field && reversed[1];
    if (!field) {
      const tokens = body.replace(/^the\s+/i, "").replace(/\s*[:=]\s*/, " ").split(/\s+/);
      // Prefer a longer caption ("From City") over a shorter prefix ("From").
      for (let count = Math.min(5, tokens.length); count > 0; count--) {
        const label = tokens.slice(0, count).join(" ");
        field = choose(targets.filter(item => normalize(item.label).split(" ").length === count), label);
        if (!field) continue;
        value = tokens.slice(count).join(" ").replace(/^(to|as|is)\s+/i, "");
        break;
      }
    }
    if (!field || !value || value.length > 100 || /\b(?:as|for|in|from)\b/i.test(value)) return null;
    value = value.replace(/^["“](.*)["”]$/, "$1");
    if (!value.trim()) return null;
    return { type: "fill_form", fields: [{ fieldIndex: field.index, value }], reason: "Select the requested option." };
  }

  return { normalize, choose, assignment };
})();
