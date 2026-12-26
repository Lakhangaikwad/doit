// A port lives only for a model wait or the final submission review. Closing
// the extension UI also disconnects the port, even in the middle of a run.
if (!globalThis.doitStatusInstalled) {
  globalThis.doitStatusInstalled = true;
  chrome.runtime.onConnect.addListener(port => {
    const review = port.name === "doit-review";
    if (port.sender?.id !== chrome.runtime.id || (!review && port.name !== "doit-thinking")) return;

    const host = document.createElement("div");
    host.style.cssText = "all:initial!important;position:fixed!important;bottom:22px!important;left:50%!important;transform:translateX(-50%)!important;z-index:2147483647!important;pointer-events:none!important;";
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = `
      div { display:flex; align-items:center; gap:10px; white-space:nowrap;
        font:500 13px/1.4 system-ui,sans-serif; color:#f7f9f6;
        border-radius:32px; padding:6px 6px 6px 16px; background:#17191af7;
        border:1px solid #ffffff38; box-shadow:0 4px 18px #0003,0 12px 36px #0002; }
      b { font-size:15px; letter-spacing:-.5px; }
      span { color:#cdd3cc; }
      i { display:flex; align-items:center; gap:2px; height:20px; }
      i::before, i::after, em { content:""; width:3px; height:15px; border-radius:3px; background:#d8f36c; }
      i::before, i::after { height:8px; }
      @media (prefers-reduced-motion:no-preference) {
        i::before, i::after, em { animation:beat .55s ease-in-out infinite alternate; }
        i::before { animation-delay:-.32s; } i::after { animation-delay:-.18s; }
        @keyframes beat { to {transform:scaleY(.42)} }
      }
      button { pointer-events:auto; border:none; cursor:pointer; border-radius:20px;
        padding:7px 12px; background:#482d2d; color:#ffb5aa; font:600 12px system-ui,sans-serif; }
      button:hover { background:#693634; }
      button::before { content:""; display:inline-block; border-radius:2px; margin-right:6px;
        width:8px; height:8px; background:currentColor; }
    `;
    const bar = document.createElement("div");
    const wave = document.createElement("i");
    wave.append(document.createElement("em"));
    const brand = document.createElement("b");
    brand.textContent = "doit.";
    const label = document.createElement("span");
    label.textContent = review ? "Review form" : "Thinking…";
    const stop = document.createElement("button");
    stop.type = "button";
    stop.textContent = "Stop";
    stop.title = "Stop task (Esc twice)";
    stop.onclick = event => {
      if (!event.isTrusted) return;
      event.stopPropagation();
      port.postMessage("stop");
    };
    bar.append(wave, brand, label, stop);
    root.append(style, bar);
    // Stay outside body text and control discovery. Avoid flashing on fast replies.
    const timer = setTimeout(() => document.documentElement.append(host), review ? 0 : 300);
    port.onMessage.addListener(seconds => {
      if (review && Number.isInteger(seconds)) label.textContent = "Submitting in " + seconds + "s";
    });
    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      host.remove();
    });
  });
}
