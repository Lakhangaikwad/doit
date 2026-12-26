// Shared by actions in this tab's isolated world. No field text enters the overlay.
globalThis.doitPointer ??= (() => {
  let active;
  let last;
  const translate = ({ x, y }) => `translate(${x.toFixed(2)}px,${y.toFixed(2)}px)`;
  const arrow = () => {
    const pointer = document.createElement("div");
    pointer.setAttribute("aria-hidden", "true");
    pointer.style.cssText = "position:fixed;top:0;left:0;z-index:2147483647;width:28px;height:34px;pointer-events:none;filter:drop-shadow(0 1px 1px white) drop-shadow(0 2px 3px #091e2844)";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 28 34");
    svg.setAttribute("width", "28");
    svg.setAttribute("height", "34");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M3 3 Q2 1 5 2 L25 15 Q27 17 24 17 L16 18 L11 26 Q10 28 9 25 Z");
    path.setAttribute("fill", "#daf66c");
    path.setAttribute("stroke", "#142621");
    path.setAttribute("stroke-width", "2");
    svg.append(path);
    pointer.append(svg);
    return pointer;
  };

  const css = `
    div { position:absolute; top:0; left:0; pointer-events:none; }
    .ring { box-sizing:border-box; border:2px solid #08765a; background:#c2f85312;
      box-shadow:0 0 0 2px #dafa72,0 0 0 3px #ffffffdf,0 3px 18px #0c835b40; }
    .tag { position:absolute; white-space:nowrap; padding:5px 10px; border-radius:12px;
      background:#152620; color:#dbfa73; box-shadow:0 2px 8px #06251f36;
      font:750 13px/1.15 system-ui,sans-serif; letter-spacing:-.4px; }
    small { margin-left:7px; font:600 11px/1 system-ui,sans-serif; color:white; }
    @media (prefers-reduced-motion:no-preference) {
      .ring { animation:focus 150ms ease-out; }
      .press svg { animation:tap 210ms ease-out; transform-origin:3px 3px; }
      .press::before { content:""; position:absolute; width:34px; height:34px; left:-17px; top:-17px;
        border:2px solid #138860; box-shadow:0 0 0 2px #daf66c; border-radius:50%;
        animation:ripple 330ms ease-out forwards; }
      .done { transition:opacity 180ms 260ms; opacity:0; }
    }
    @keyframes focus { from { opacity:.3; transform:scale(1.02,1.12); } }
    @keyframes tap { 35% { transform:scale(.76); } }
    @keyframes ripple { from { transform:scale(.2); } to { opacity:0; transform:scale(1.25); } }
  `;

  async function act(target, { runId, speed, field, progress }, perform) {
    globalThis.doitDismissGuide?.();
    active?.remove();
    const input = globalThis.doitUserInput?.count;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = speed === "fast" ? 60 : speed === "deliberate" ? 550 : 160;
    const host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;overflow:hidden!important;";
    const style = document.createElement("style");
    style.textContent = css;
    const layer = document.createElement("div");
    const ring = document.createElement("div");
    ring.className = "ring";
    const cursor = document.createElement("div");
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = "doit.";
    if (progress) {
      const count = document.createElement("small");
      count.textContent = progress;
      tag.append(count);
    }
    const icon = arrow();
    icon.style.position = "absolute";
    cursor.append(icon, tag);
    layer.append(ring);
    if (!reduced) layer.append(cursor);
    host.attachShadow({ mode: "closed" }).append(style, layer);

    let frame, timer, animation, point, previous;
    const remove = () => {
      if (active?.remove !== remove) return;
      active = null;
      clearTimeout(timer);
      if (frame) cancelAnimationFrame(frame);
      animation?.cancel();
      host.remove();
    };
    active = { runId, remove };
    // Follow scrolling containers, menu transitions and layout shifts without
    // changing the target's styles or intercepting the real user's input.
    const position = () => {
      const { left, top, width, height } = target.getBoundingClientRect();
      if (!width || !height || target.isConnected === false) return remove();
      const bounds = [left, top, width, height].join(",");
      if (bounds === previous) return;
      previous = bounds;
      Object.assign(ring.style, {
        left: `${left - 3}px`, top: `${top - 3}px`, width: `${width + 6}px`, height: `${height + 6}px`,
        borderRadius: `${Math.min(height / 2 + 3, (parseFloat(getComputedStyle(target).borderRadius) || 3) + 3)}px`,
      });
      point = { x: left + width * (field ? .81 : .56), y: top + height * (field ? .76 : .6) };
      cursor.style.transform = translate(point);
      const flip = point.x + (progress ? 125 : 80) > innerWidth;
      tag.style.left = flip ? "auto" : "19px";
      tag.style.right = flip ? "6px" : "auto";
      tag.style.top = point.y + 53 > innerHeight ? "-30px" : "21px";
      // Mirror the arrow at the viewport edge so the tip stays on target.
      icon.style.transform = `scale(${point.x + 28 > innerWidth ? -1 : 1},${point.y + 34 > innerHeight ? -1 : 1})`;
      icon.style.transformOrigin = "3px 3px";
    };
    const track = () => {
      position();
      if (active?.remove === remove) frame = requestAnimationFrame(track);
    };

    try {
      const from = last || { x: innerWidth - 54, y: innerHeight - 60 };
      position();
      if (!point) throw new Error("The target disappeared.");
      document.documentElement.append(host);
      frame = requestAnimationFrame(track);
      if (!reduced) {
        const dx = point.x - from.x, dy = point.y - from.y;
        const bend = Math.min(.13, 48 / Math.max(1, Math.hypot(dx, dy)));
        const path = [0, .25, .5, .75, 1].map(t => {
          const arc = 4 * t * (1 - t) * bend;
          return { transform: translate({ x: from.x + dx * t + dy * arc, y: from.y + dy * t - dx * arc }) };
        });
        animation = cursor.animate(path, { duration, easing: "cubic-bezier(.28,.7,.22,1)" });
        await animation.finished.catch(error => { if (error.name !== "AbortError") throw error; });
        animation = null;
      }
      if (runId && globalThis.doitCanceledClick === runId) throw new Error("Task stopped.");
      if (input !== globalThis.doitUserInput?.count) throw new Error("You took over the page.");
      if (active?.remove !== remove) throw new Error("The target changed.");
      position();
      if (active?.remove !== remove) throw new Error("The target disappeared.");
      last = point;
      cursor.className = "press";
      const result = await perform();
      // A dropdown can hand off to its option while the outer action waits.
      if (active?.remove === remove) {
        layer.className = "done";
        timer = setTimeout(remove, 460);
      }
      return result;
    } catch (error) {
      remove();
      throw error;
    }
  }

  return { act, arrow, cancel(runId) { if (active?.runId === runId) active?.remove(); } };
})();
