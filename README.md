# doit.

A Chrome/Chromium Manifest V3 assistant for researching and acting on webpages. Choose OpenAI, Claude, a custom OpenAI-compatible API, or Ollama. The model suggests one step at a time. The extension checks each target against the page before acting and verifies the result.

## Install or update

1. Open `chrome://extensions` and enable **Developer mode**.
2. Choose **Load unpacked** and select this `doit` folder. If you already loaded it, click **Reload** on the extension card.
3. Open doit and click the sliders icon. **Controls** lets you choose the popup, the side panel or a floating window. You can set the popup width or drag the side panel's edge to resize it.

## Talk, type and take over

- **Floating window:** press **Alt+Shift+D** (**Option+Shift+D** on Mac) or click the window icon in the header. The window stays linked to the tab you opened it from. Opening it from the header carries your draft and Guide me selection into an empty window without sending anything. You can change the shortcut at `chrome://extensions/shortcuts`.
- **Speech language** — In **Settings → Controls**, select your main spoken language and save. English-language browsers start with English (India). Choose **Browser language** to follow Chrome. Other choices include Hindi and Marathi. Browser speech needs no separate API key and may process audio online. Language support varies by browser.
- **On-device transcription** — Select **Transcribe on this device only** and download the pack if Chrome offers one. Save after the pack is ready. Once enabled, an unavailable pack stops dictation. Your selected chat model may still receive the transcript and charge for automation.
- **Hands-free voice:** click the mic once and speak. doit sends each request after a short pause and keeps listening while it works. Say what to do differently at any time to redirect it. Chrome only accepts site permission after a click, so on a new site you may need to click **Allow site** once. Click the mic again to finish. Press Esc while idle to discard unfinished speech. It also turns off after about a minute without speech. Choose **One request at a time** in settings for single dictation.
- **Follow-ups:** requests on the same tab and site form one conversation, so “open the second one instead” works. Moving to another site or choosing **New task** starts over.
- **Filling in forms:** say what to enter, such as “fill in this form: Asha Rao, asha@example.org, topic Billing”. doit matches your details to text fields, menus, radio buttons, checkboxes, dates and rich text boxes, fills them together and checks each one. It asks for required details that you left out. It submits only if you ask it to, and it never ticks a box that agrees to terms for you.
- **Dropdowns and typos:** try “Select Fortunate as Consignor” or “Select From City Pune”. A single clear selection can run locally without a model request. The extension opens supported lookup menus, types a query, checks the options and selects a unique match. It tolerates small spelling mistakes and transposed letters in names. When two options tie, give the full name. Use exact codes and numbers. A label such as “Payment type” can appear on an editable freight form without authorizing the extension to submit it.
- **Your OK:** outside a form, doit asks before it presses a control such as Send, Save, Submit or Post.
- **Quick commands:** try “नीचे स्क्रॉल करो”, “वर स्क्रोल करा”, “रुको” or “थांबा”. Short commands for scrolling and stopping run without a chat model call. Try “Consignor mein Fortunate select karo” for an English field and customer name in a Hindi command.
- **Take over:** use the page whenever you like. doit waits until you pause. If you clicked, typed or scrolled, it checks the page again before choosing a step.
- **Stop:** click **Stop** in doit or on the page while it thinks or reviews a form, say “stop”, press **Esc** in doit, or press **Esc** twice within a second on the page.
- **Review:** doit waits three seconds before it submits a form so that you can cancel. Clicking, typing or scrolling on the page during review cancels submission. Search forms are sent at once.
- **Guide me:** highlights a control on the page and shows a short note beside it. It never clicks.
- **Working out the steps:** ask for the goal, such as “open the Shreeman Legend channel”. If it isn't on the page, doit searches the site, waits for the results and opens the closest match. It says so only when the results have nothing plausible.

## Connect a model

| Provider | What to enter |
| --- | --- |
| OpenAI | Select a preset such as GPT-5.4 mini and paste your [OpenAI API key](https://platform.openai.com/api-keys). The extension uses the [Responses API](https://developers.openai.com/api/docs/guides/structured-outputs) at `api.openai.com` with `store: false`. |
| Claude (Anthropic) | Select a preset such as Claude Haiku 5.5 and paste a [workspace-scoped Anthropic API key](https://platform.claude.com/docs/en/get-api-key). The extension uses the [Messages API](https://platform.claude.com/docs/en/api/messages/create) at `api.anthropic.com`. |
| OpenAI-compatible API | Enter the HTTPS API base URL, usually ending in `/v1`, the model ID and a key for that server. The extension appends `/chat/completions`. Editing the endpoint clears the key field. |
| Ollama | Start Ollama on this device. Choose **Find installed models**, allow the local endpoint and select a chat model, or enter its exact name from `ollama list`. The default endpoint is `http://localhost:11434`. If Ollama returns 403, allow the indicated extension origin in `OLLAMA_ORIGINS` and restart Ollama. |

1. Choose the provider and model. For OpenAI or Claude you can also choose **Custom model ID**. Use a model your API account can access that supports structured JSON output.
2. Click **Save connection** and approve access to the endpoint. Each provider has separate saved settings. Saving makes it active. With two or more saved providers, switch models below the input or choose **Manage models…** to edit connections. Switching the saved connection during a task stops further requests for that run.
3. Click **Test connection** to check the saved model and its response time. This sends a short sample prompt with no browsing data or chat history. API charges can apply to tests and tasks.
4. Return to a regular webpage and try “Summarize the visible text” or “Open the Details tab.” Press **Enter** to send and **Shift+Enter** for a newline. Approve site access when prompted. Use **Pages visited** to review sources.

## Token use and local models

- Expand **Activity** to see model requests and reported input and output tokens for the latest task. Missing provider counts appear as unavailable or partial. These counts exclude speech recognition and connection tests.
- Try “Click History”, “Fill City with Pune”, “Type A12 into Invoice number”, or “Select Fortunate as Consignor”. A clear single step with a unique match runs in the extension. Local steps still check the live page, verify the result and respect review prompts. “Search for Pune” can use a single search form locally. Ambiguous or multi-step requests can still use your model.
- When a model is needed, doit ranks controls and fields using your request, removes duplicate links and limits repeated page text and history. Long pages can have omitted details. Include a field name or distinctive words from the page to bring a specific item into the prompt. A direct page summary uses a larger text budget without the action inventory.
- Ollama uses a smaller prompt, a task-specific JSON schema, temperature zero, a 4K or 8K context and a request to disable thinking. It keeps the model loaded for ten minutes after use to speed up follow-ups. Choose a locally installed chat model with structured output support. Model downloads and cloud models are outside the extension.

## Speed and privacy

- Watch the lime cursor move between controls and outline the active field. For a multi-field fill, the counter shows which field doit is editing. Choose **Settings → Controls → Pointer speed** to adjust clicks, searches, dropdowns and fills. With reduced motion enabled, the outline appears without a moving cursor. Press **Stop** to interrupt a pending action. Completed edits remain on the page.
- The initial OpenAI and Claude presets favor short response times. Page capture discovers open shadow roots once per snapshot and stops collecting controls when it reaches the limit. After each action, doit checks for a result early and gives slower pages time to update. Scrolling waits for the browser's completion event with a bounded fallback. Reduced motion skips pointer animation and smooth scrolling.
- The extension requests access to the current site and model endpoint as needed. Session consent starts enabled. Turn it off under **Privacy** to stop page sharing. During a task, doit notes when you use the mouse or keyboard on the page, but never which keys you press other than Esc. Model requests can include your task, recent requests from the same conversation, prior step notes, visible text, URLs, interactive controls and safe form details. Current input values are omitted from the field descriptors, which only say whether a field is filled. Page text, URLs and chat can still contain private information.
- Saved keys live in this browser profile's local extension storage and are sent to the selected API for authentication. Use your own key on a trusted profile. For a shared deployment, keep service credentials on a backend. **Delete saved model settings** clears all saved connections. Use Ollama for local inference.
- To dictate, click the mic. If permission is needed, a setup window opens. Click **Allow microphone**, choose **Allow** in the browser prompt, then click **Done**. Return to your webpage, reopen doit and click the mic again. Setup releases the microphone immediately. Voice input uses the browser's speech service, which may process audio remotely for as long as the mic is on. Finished requests are sent as tasks.
- If the prompt is missing, choose **Open setup in a tab**. For a previous block, choose **Open microphone settings** and [allow access in Chrome](https://support.google.com/chrome/answer/2693767). On a Mac, [enable Chrome in System Settings → Privacy & Security → Microphone](https://support.apple.com/guide/mac-help/control-access-to-the-microphone-on-mac-mchla1b1e1fe/mac). Return to setup and choose **Try again**.
- Task state lives in `chrome.storage.session`. The latest 100 conversation logs are stored locally, including chat, proposed actions, outcomes and errors. Logs omit page snapshots and shorten long entries. Anything in chat may be logged. Open **Settings → Privacy** to export or clear logs.

## Tests

Run `node --test tests/*.test.js` with Node.js 22 or newer. The tests simulate Chrome APIs, pages and model replies. They require no API credentials.

## Current limitations

- Research is limited to the current site. Click targets are resolved by accessible name, role, and page scope (plus row context when needed), must be unique, and are checked again against the live page and hit-tested before a click. For category, folder, and tab requests, doit avoids message-row actions such as starring an email; for mail-reading requests, it prefers the sender/subject link over row actions such as Star or Archive. If it cannot identify a safe unique target, it does not click. It can click visible same-site links and controls for an explicitly requested task, but never opens external links or intentionally reloads. Same-site links that normally open a new tab open in the current one. A same-site link may use the site's normal in-app navigation. Tasks that depend on site-specific interactions require the page to expose a safe search and visible matching controls; doit has no direct integrations with individual sites. It can automatically submit explicitly requested same-site GET/POST searches and ordinary forms that pass its non-sensitive checks. Playback gets at most one retry when the page still exposes a Play control and reports media as stopped; form submissions are not automatically retried to avoid duplicates. It pauses after ten automatic actions. Choose **Continue** to carry on.
- It reads visible DOM text, links, and non-sensitive form labels/options. Browser-internal pages, canvas-only content, inaccessible frames, and sites that block automation may not work. Custom menus need an identifiable field and exposed options. Results delayed by a slow server or rendered outside the visible list can be missed.
- Use Ollama to keep inference local. Remote providers receive the submitted page content and safe form descriptors.
- Password, API-key, token, payment, security, account, and destructive forms remain excluded. Fields outside an eligible same-site form are filled when your task asks to enter something, and otherwise require your review; a form is submitted only when your task explicitly asks to submit it. Comment and reply requests require a clearly labeled comment/reply field; doit will not substitute a search field.
