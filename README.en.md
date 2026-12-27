<p align="center">
  <img src="./extension/icons/icon-128.png" width="64" height="64" alt="">
</p>

<h1 align="center">By Your Side</h1>

<p align="center">An AI assistant in Chrome’s side panel that can read a page and act on it.</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/by-your-side/emmojfmjolcafmjicpdaeljfgmefacng"><strong>Install for Chrome</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#data-and-privacy">Privacy</a> ·
  <a href="./README.md">Chinese</a>
</p>

> Fill out the reservation for four under Wang Xiaoming, phone 13800000000. Leave it for me to review.

The assistant fills in the party size, name, and phone number on the restaurant’s website. You can edit the details, undo all three changes, or submit the reservation yourself. [View the original screenshot](./extension/assets/demo/fill-a-form.jpg)

**The interface is in Simplified Chinese.** This guide describes the controls in English. You can ask questions in English if your model supports it.

## Quick start

1. **Open the side panel.** Install the extension in desktop Chrome, then select By Your Side from the Extensions menu.
2. **Connect a model.** Click the connection button in the empty panel. Search for your provider, sign in or enter an API key, then choose a main model. To change providers later, open the top-right menu and choose the model and voice settings.
3. **Try it here.** Return to [this repository](https://github.com/yishu-ziyu/By-Your-Side#readme) and ask “When was the latest stable version released? Give me the version number and a link to the release.” Check the link against the [latest release](https://github.com/yishu-ziyu/By-Your-Side/releases/latest).

You supply the model account. Your provider sets the fees and usage limits. This guide covers `v0.3.0`. If the Plugins section or the in-page picker is missing, compare your installed version with the latest release.

<details>
<summary>Install a ZIP or build from source</summary>

Download the file ending in `-unpacked.zip` from [GitHub Releases](https://github.com/yishu-ziyu/By-Your-Side/releases/latest) and unzip it.

For the latest changes on `main`, build the extension with Node.js 22 or later and npm.

```bash
git clone https://github.com/yishu-ziyu/By-Your-Side.git
cd By-Your-Side
npm install
npm run build
```

Open `chrome://extensions`, turn on **Developer mode**, and choose **Load unpacked**. For a ZIP, select the extracted folder containing `manifest.json`. For a source build, select `extension/dist/`. Open the side panel and continue with step 2.

</details>

## What to try on a page

| Task | How to try it |
| --- | --- |
| Compare options | Open two hotel booking pages and ask “What’s the cancellation deadline for each?” You can also compare PDFs. |
| Check a video | Ask “How did the speaker explain this concept?” The assistant can look it up when captions are available. |
| Understand a passage | Select text to explain, translate, or fact-check it. The answer appears beside the passage. Select a table to turn it into a chart. |
| Save a tool | Ask “Turn this price list into a calculator with adjustable quantities.” Save the tool. Next time you visit the site, type `/` in the panel to reopen it. |
| Find a setting | Press `⌘+J` or `Ctrl+J` and ask “Where do I change my shipping address?” Follow the circles on the page or hand the task over to the assistant. |
| Edit a draft | Press `⌘+J` or `Ctrl+J`, point to a text field, then type or dictate “Make this two sentences and keep the dates.” The assistant edits the text in place. |

The [site reading guide](./SITE_READING.md) (in Chinese) covers what the assistant can read on X, YouTube, Bilibili, GitHub, Xiaohongshu, Zhihu, and flomo, including long posts, playlists, and comments.

### Keyboard shortcuts

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Open the side panel | `⌘+Shift+Y` | `Ctrl+Shift+Y` |
| Ask about selected text, or point to an item if nothing is selected | `⌘+J` | `Ctrl+J` |
| Show a bilingual page, or press again to restore it | `Option+T` | `Alt+T` |

If a shortcut doesn’t work, check its binding at `chrome://extensions/shortcuts`. For page translation, also check that it’s enabled under Plugins.

## When the assistant pauses

The assistant uses your signed-in account. Check the site, recipient, and content before you approve an action.

- **Taking over.** When you interact with the page, the assistant pauses briefly and resumes when you finish. Use the takeover button to keep it paused. Hand the page back to resume, or stop the task altogether.
- **Sending, submitting, and deleting.** When the assistant detects that an action will send a message, publish a post, submit a non-search form, or delete something, it asks for confirmation. Declining to send blocks further send attempts for that turn.
- **Paying.** When it recognizes a purchase, checkout, or payment button, it brings the tab forward and highlights the button for you to click.

**What can you undo?** You can restore ordinary form fields before submission. Password fields and rich-text editors are excluded. To retract a message, cancel an order, or reverse a saved change, use the website’s own controls.

Chrome restricts access to internal pages, extension pages, and the Chrome Web Store. You can paste text or a screenshot instead. Canvas apps and custom editors can also be hard for the assistant to navigate.

## Data and privacy

- **Who sees the content?** Chats, settings, and memories are stored locally. The extension sends relevant messages, page excerpts, screenshots, or audio to your configured model or voice provider. Websites may receive what you type even before you submit.
- **How do I stop activity logging?** It’s on by default and may record URLs, clicks, searches, and some form entries. With the panel open, the model may process these records to identify routines, which can use credits. Open Memory in the panel and find the list of observed actions. Pausing leaves past records intact. Use the separate delete-all button to clear them.
- **Can pages still be shared automatically?** Yes. Proactive suggestions have a separate switch in Web settings. With that switch on, the model may receive excerpts from the current page and recent pages.
- **Where are backups?** When memory changes, the extension backs up selected memories and task data to `By-Your-Side` in your Downloads folder. These files are **unencrypted** and exclude service credentials. Protect and delete them separately.

See the [privacy policy](./PRIVACY.md) (in Chinese) and [security model](./SECURITY_MODEL.md). A page can contain misleading instructions, so review consequential actions yourself.

## Models, voice, and local connections

One main model is enough for chat and browser tasks. Optionally, choose a fast model for translation, selected text, and rewrites. If you set a backup model, its provider may receive the conversation when the main model fails or hits a rate limit.

<details>
<summary>Supported accounts, API keys, and voice services</summary>

- **Account sign-in** works with ChatGPT (OpenAI Codex), Kimi For Coding, GitHub Copilot, and xAI. Google Antigravity uses the local connector below.
- **API keys** work with DeepSeek, Kimi / Moonshot, MiniMax, StepFun (Step Plan), Zhipu GLM, Qwen, Xiaomi Token Plan, OpenDesign, Anthropic, OpenAI, Google Gemini, OpenRouter, Groq, Cerebras, Together, Fireworks, Mistral, Hugging Face, Command Code, OpenCode Go, Inception, and custom OpenAI-compatible endpoints. Check settings for the available models.
- Open **Voice** in settings to choose a dictation service. Dictate with Chrome, StepFun, MiniMax’s mainland China plan, or SiliconFlow. Push-to-talk and live voice chat are experimental.

</details>

### Use a Google Antigravity account

On macOS or Linux, install the ACP-capable [Google Antigravity CLI](https://antigravity.google/docs/getting-started?tab=cli) and make sure `agy` is on your `PATH`. With Node.js 22 or later, run the [local connector](./connector/bys-connector.mjs) installer from the repository root.

```bash
node connector/bys-connector.mjs install
```

In model settings, select Antigravity, sign in with Google, and allow native messaging. The CLI manages your Google credentials. Choose a main model in the extension once connected.

<details>
<summary>Delegate from Claude Code or Codex, or preview Chinese dictation on macOS</summary>

**Delegation** uses the same connector and doesn’t require a Google account. Run the MCP registration command printed by the installer for your client. In the Experiments section, enable delegation from Claude Code and Codex. Tasks appear in the side panel. You still approve sending and handle payments yourself.

**Chinese dictation previews** require macOS 26 or later and a Swift compiler. This command is for Chrome. For another supported browser, substitute its `NativeMessagingHosts` directory.

```bash
node connector/bys-connector.mjs install-dictation "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
```

Under Voice, choose the MiniMax mainland China plan for dictation. The preview runs on your Mac. Once you confirm, the recording goes to MiniMax for transcription and counts toward your plan.

</details>

## Development

Start with the [project map](./MAP.md), [contribution guidelines](./AGENTS.md), and [extension guide](./extension/src/AGENTS.md) (in Chinese). For build instructions, expand the source installation section under [Quick start](#quick-start).

| Goal | Command |
| --- | --- |
| Check a change | `npm run check:code` |
| Run the full set of static checks and build | `npm run check:all` |
| Run simulations | `npm run sim` |
| Inspect the browser test environment | `npm run lab -- env` |
| Run a relevant case in isolated Chrome | `npm run lab -- case <case-name>` |

Browser tests may call a real model and use credits. Check the [test guide](./scripts/acceptance/AGENTS.md) and [case list](./scripts/acceptance/promises.mjs) first.

<details>
<summary>How a request moves through the extension</summary>

The [side panel](./extension/src/sidepanel) sends your request to the [background service worker](./extension/src/background). The [offscreen document](./extension/src/inproc) hosts the [agent loop](./agent/src) and talks to the configured model. For page actions, the worker checks who controls the tab and whether the action needs approval, then runs it and returns the result.

[Content scripts](./extension/src/content) handle text selection, translation, and on-page guidance. [Settings](./extension/src/settings) manage connections and preferences. [Shared code](./shared) defines messages, action policies, and log redaction. Interactive charts and mini-tools run in an offline sandbox. Mini-tools require a click before they can act on a page.

See also the [connector](./connector), [code checks](./scripts/checks), [formal models](./scripts/formal), [browser tests](./scripts/acceptance), and [evaluation tasks](./eval).

</details>

<details>
<summary>Worktrees and specialized checks</summary>

| Goal | Command |
| --- | --- |
| Create or list worktrees | `npm run task -- <branch>`, `npm run lines` |
| Check types, comments, UI, and copy | `npm run typecheck`, `npm run check:comments`, `npm run check:ui`, `npm run check:copy` |
| Verify cancellation, takeover, and send confirmation | `npm run formal -- verify` |
| Check shared imports and the negative control | `npm run formal -- shared`, `npm run formal -- shared --negative` |
| Check settings drafts with TLC | `npm run formal -- draft` |
| Run a smoke test or reload the development extension | `npm run smoke`, `npm run reload:ext` |

</details>

When [reporting a bug](https://github.com/yishu-ziyu/By-Your-Side/issues), include steps, expected and actual behavior, and the model provider. Share only public URLs and redact credentials and personal data.

## License

All rights reserved. The repository has no open-source license. See the [third-party notices](./extension/licenses/) and the [OpenUI license](./extension/src/vendor/openui/LICENSE).
