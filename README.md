# doit.

A user-supervised Chrome/Chromium Manifest V3 browser research assistant. It can inspect a permitted page, ask an OpenAI-compatible API or local Ollama model for a next step, and automatically perform safe same-site clicks, searches, scrolling, and explicitly requested ordinary form actions.

## Load locally

1. Open `chrome://extensions` in Chrome (or the equivalent extensions page in a Chromium browser).
2. Turn on **Developer mode**, choose **Load unpacked**, and select this `doit` folder.
3. Click the extension icon to open doit (popup is the default).
4. Open the settings gear in the chat to configure an OpenAI-compatible endpoint or Ollama and choose popup or side panel. Settings stay in that same popup or side panel. Provider values are kept separately when switching between Ollama and OpenAI-compatible API; save each provider's settings to retain them between sessions. Set popup width there; resize the side panel by dragging its edge.
5. Return to a regular HTTPS webpage, describe a task, and press **Enter**. Use the microphone button inside the message box to dictate and automatically send a request; the first use asks for microphone access. If Chrome doesn't prompt, check `chrome://settings/content/microphone` and Windows microphone privacy settings, including desktop-app access. Browser speech recognition may process audio through its speech service. Session consent for visible page content is enabled by default; change it in **Settings** to revoke access for the rest of the session. Shift+Enter inserts a newline. Approve site access when prompted. Visited pages are available from the top bar. doit animates safe same-site links, buttons, tabs, disclosures, and scrolling. It may move to another page on the same site when your task asks it to open a specific item. Explicit searches can use safe same-site GET/POST forms or a standalone search field with a visible search control. Ordinary non-sensitive same-site forms can be filled and submitted without confirmation when your task explicitly asks it to complete or submit them. doit checks the updated page after each action and reports observable results; playback can be verified when the page exposes media or control state.

The extension requests access only to the current site and model endpoint as needed. Its task history is held in `chrome.storage.session` for the browser session.

Conversation logs are stored locally in the browser profile and keep the latest 100 conversations. They include chat messages, proposed actions, outcomes, and errors, but do not capture page snapshots or form values. Anything typed or included in chat may still be logged, and long entries are shortened. Open **Settings** to export the logs as JSON or clear them.

## Ollama

Run Ollama locally, download a model that can follow JSON-only instructions, and enter the installed model name in settings. The default endpoint is `http://localhost:11434`. Browser CORS or local-network access policies may require allowing the extension origin in Ollama's configuration. The extension asks for endpoint host permission when saving settings.

## Remote API

Select **OpenAI-compatible API**, enter an HTTPS base URL ending in the provider's expected API prefix (commonly `/v1`), model name, and your own API key. The key is stored in this browser profile's extension storage; it is not suitable for a public, multi-user release. While session consent is enabled, remote requests include the task, visible page content and links, and safe form labels/options/destinations. Current field values are kept local and shown for your review.

## Current limitations

- Research is limited to the current site. Click targets are resolved by accessible name, role, and page scope (plus row context when needed), must be unique, and are checked again against the live page and hit-tested before a click. For category, folder, and tab requests, doit avoids message-row actions such as starring an email; for mail-reading requests, it prefers the sender/subject link over row actions such as Star or Archive. If it cannot identify a safe unique target, it does not click. It can click visible same-site links and controls for an explicitly requested task, but never opens external links or new tabs or intentionally reloads. A same-site link may use the site's normal in-app navigation. Tasks that depend on site-specific interactions require the page to expose a safe search and visible matching controls; doit has no direct integrations with individual sites. It can automatically submit explicitly requested same-site GET/POST searches and ordinary forms that pass its non-sensitive checks. Playback gets at most one retry when the page still exposes a Play control and reports media as stopped; form submissions are not automatically retried to avoid duplicates. It performs a maximum of five automatic actions per run.
- It reads visible DOM text, links, and non-sensitive form labels/options. Browser-internal pages, canvas-only content, inaccessible frames, and sites that block automation may not work.
- Use Ollama to keep inference local. Remote providers receive the submitted page content and safe form descriptors.
- Password, API-key, token, payment, security, account, and destructive forms remain excluded. Fields outside an eligible same-site form still require your review; a form is submitted only when your task explicitly asks to complete or submit it. Comment and reply requests require a clearly labeled comment/reply field; doit will not substitute a search field.
