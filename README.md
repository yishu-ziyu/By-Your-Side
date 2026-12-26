# By Your Side

**An AI agent that works alongside you in Chrome.**

Read pages, navigate websites, and carry out multi-step tasks from a side panel that keeps you in control.

`Chrome Extension (Manifest V3)` · `Local-First Runtime` · `Human-in-the-Loop`

[Chrome Web Store](https://chromewebstore.google.com/detail/by-your-side/emmojfmjolcafmjicpdaeljfgmefacng) · [GitHub Releases](https://github.com/yishu-ziyu/By-Your-Side/releases/latest) · [Quick Start](#quick-start) · [Features](#features) · [See It in Action](#see-it-in-action) · [How It Works](#how-it-works) · [Safety & Control](#safety--control) · [Development](#development) · [简体中文](./README.zh-CN.md)

---

## Why By Your Side?

Most browser work splits across two awkward tools. Standalone chat tabs cannot see what is on your screen, so you spend half your time copying text, describing layouts, and pasting answers back into forms. Headless browser agents go to the other extreme: they spin up an isolated browser without your logins, act out of sight, and stall when a page asks for two-factor authentication or a judgment call.

**By Your Side** lives inside the Chrome you already use. It sits in the native Side Panel next to your open tabs, reads live page structure, and acts inside your active session only when you ask. Every step reports what it did and how long it took. Before sending a message, submitting a non-search request, or touching a checkout button, it stops and leaves the decision to you.

---

## Features

### Grounded reading with verifiable citations
Ask questions across active tabs, background tabs, PDFs, and video captions. First-turn page reads handle modern `display:contents` layouts, surface visible main-text links, and skip unrelated page bodies when a question does not depend on the current page. Citations, figures, and flowchart nodes link back to verified source passages on the live webpage without scrolling your viewport away, and selecting text in the Side Panel binds each quote into its own follow-up block.

### On-demand reading for seven sites
Ask about the open page on X, YouTube, Bilibili, GitHub, Xiaohongshu, Zhihu, or flomo. For example, a chapter list can answer “What comes next?” while a question about a specific explanation may require captions. The [site reading guide (in Chinese)](./SITE_READING.md) covers what the assistant sees first, what it can look up, and the results of side panel tests before and after each change.

### Point-and-ask, in-page guidance, margin notes, and translation plugin
Press `Cmd+J` (`Ctrl+J` on Windows/Linux) on any HTTP(S) page to open a floating composer beside your cursor: type or dictate by voice while pointing at elements, fill or rewrite text in place with multi-step undo, or ask "how do I do this?" to get hand-drawn on-page step circles with a one-click **Do it for me (`你帮我做`)** handoff. Highlighting text opens an adaptive toolbar (**Generate Chart** for tables, **Add Event** for dates, **Find Route** for addresses, **Fact-Check** for claims) with paper-toned margin cards. Full-page inline translation (`Alt+T`) lives under **Plugins** with a full toggle, custom translation text color, and in-place restore.

### Co-piloted multi-step web actions with pre-submit undo
Navigate tabs, read and act inside same-site iframes, click controls, fill forms, make surgical edits in rich-text editors without losing formatting, select dropdowns, upload or download files, and run multi-step browser programs (`browser_run`). Whenever you touch or edit the active tab while the assistant is working, it immediately yields the cursor, lets you steer right from the edge capsule, and resumes automatically once you finish. After form fills, DOM readback verifies saved values and exposes a one-click **Restore** action before submission.

### Sandboxed charts, answer UIs, and reusable mini-tools
Generate interactive charts, diagrams, and page-specific mini-tools directly inside an answer. Mini-tools run inside strict offline sandboxes: they read the current page first and trigger page actions only when you click inside the tool. Saved mini-tools and learned site workflows resurface as up to two starter buttons above the input box when you start a new chat on that site.

### Unified voice and live dictation
Choose between built-in Chrome dictation, StepFun, MiniMax China plan live Chinese preview & finalization, SiliconFlow, push-to-talk, and realtime duplex voice—all without switching between "chat mode" and "task mode". Open sites, steer, or cancel mid-utterance while listening to spoken updates.

### Direct multi-provider connections, no middleman server
Connect straight from the extension's offscreen runtime to your own accounts and keys, with live provider model-list refresh so newly released models appear without waiting for an extension update:
- **Account sign-in (OAuth / local CLI)**: OpenAI Codex (ChatGPT account), Kimi For Coding, Google Antigravity, GitHub Copilot, and xAI.
- **API keys**: Anthropic, OpenAI, Google Gemini, DeepSeek, OpenDesign, StepFun, OpenRouter, Moonshot AI, MiniMax, Qwen, Xiaomi Token Plan, Zhipu GLM, Groq, Cerebras, Together, Fireworks, Mistral, Hugging Face, Command Code, OpenCode Go, Inception, or any **custom OpenAI-compatible endpoint**.
- **Role routing with guardrails**: Assign separate **Main**, **Fast** (selection, translation, `Cmd+J` rewrites, verification, and memory—prioritizing genuinely fast models and warning on forced-thinking or single-concurrency clashes), and **Backup** (cross-provider failover) models with per-provider concurrency gating.

---

## See It in Action

A typical task: asking the assistant to fill out a store reservation form while holding short of submission.

![By Your Side with three reservation fields filled in on the page, a one-click undo link in the side panel, and the form left unsubmitted](./extension/assets/demo/fill-a-form.jpg)

What happens in this turn:
1. **Task bound to page context**: You ask *"Fill out the reservation for 4 people, Wang Xiaoming, 13800000000, hold off on submitting"* while viewing the reservation page.
2. **Verified execution receipt**: The agent fills all three inputs, reads back their values, and collapses the work into a single receipt (`3 fields filled · 12s`) with an expandable step trace.
3. **One-click undo before submit**: Because the form has not been sent to the server, the receipt exposes a live undo action to restore the three inputs to their prior values.
4. **Clean handoff**: The agent stops before the submit button so you can inspect the page and submit yourself.

---

## Quick Start

### Option A: Install from Chrome Web Store (Recommended)

Install **[By Your Side on the Chrome Web Store](https://chromewebstore.google.com/detail/by-your-side/emmojfmjolcafmjicpdaeljfgmefacng)** for desktop Chrome (`120+`), then pin the extension or press `Cmd+Shift+Y` (`Ctrl+Shift+Y` on Windows/Linux) and jump to [Connect a model provider](#connect-a-model-provider-required). Chrome updates the store release automatically after each store review.

### Option B: Download a prebuilt release from GitHub (No build required)

Download the latest `by-your-side-*-unpacked.zip` from **[GitHub Releases](https://github.com/yishu-ziyu/By-Your-Side/releases/latest)**, unzip it, open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** on the extracted folder.

### Option C: Build and load from source (Development build)

#### Prerequisites

- **Node.js** `>= 22.0.0` (`.node-version` pins Node `22`)
- **npm** (included with Node.js)
- **Google Chrome** `120+` on desktop (macOS, Linux, or Windows)

#### 1. Clone and install dependencies

```bash
git clone https://github.com/yishu-ziyu/By-Your-Side.git
cd By-Your-Side
npm install
```

#### 2. Build the extension

```bash
npm run build
```

This bundles the Service Worker, Side Panel, Offscreen Agent Runtime, Content Scripts, PDF/QuickJS WebAssembly assets, and `manifest.json` into **`extension/dist/`**.

#### 3. Load unpacked in Chrome

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the **`extension/dist`** directory (do not select `extension/` itself; the compiled entrypoints live in `extension/dist`).
4. Pin **By Your Side** to your Chrome toolbar, or press `Cmd+Shift+Y` (`Ctrl+Shift+Y` on Windows/Linux) to open the Side Panel.

### Connect a model provider (Required)

> **Interface language note**: Built-in UI chrome in `v0.3.0` uses Simplified Chinese labels, while prompts, page reading, translations, and answers work in English, Chinese, and other languages supported by your model.

1. In the Side Panel header, open the menu (`...`) and open **Settings → Models & Connections (`模型与连接`)** (or right-click the extension icon and open **Options**).
2. Pick a provider and either sign in (OpenAI Codex / ChatGPT, Kimi For Coding, Google Antigravity, GitHub Copilot, or xAI) or paste an API key / custom OpenAI-compatible base URL.
3. Wait for the connection check (`OK` handshake) to pass and set it as your **Main** model (Main alone unlocks every feature). Optional:
   - **Fast model**: Handles selection glosses, translation, `Cmd+J` rewrites, answer verification, and memory—pick a genuinely low-latency model (and a separate provider if your main model is single-concurrency).
   - **Backup model**: Takes over automatically on transient errors or rate limits—pick a different provider from Main.
   - **Dictation & Voice**: Configure under **Voice (`语音`)** in the left settings sidebar.

### Local connector (Google Antigravity / Claude Code & Codex delegation / macOS live dictation)

[`connector/bys-connector.mjs`](./connector/bys-connector.mjs) enables three optional local integrations:

1. **Install the native host (macOS / Linux)**: Run `node connector/bys-connector.mjs install` from this checkout to register native messaging hosts for Chrome, Edge, Brave, and Ego Lite.
2. **Use a Google Antigravity account**: Install the [Google Antigravity CLI](https://antigravity.google/docs/getting-started?tab=cli) with ACP support (`agy` on `PATH`), then open **Settings → Models & Connections → Antigravity** and click **用 Google 账号登录**. Credentials stay in the CLI; browser execution and approval guards stay in the extension.
3. **Delegate browser tasks from Claude Code or Codex**: Register the printed `by-your-side` MCP command and turn on **让 Claude Code、Codex 派任务** under **Settings → Labs (`实验功能`)**.
4. **macOS live Chinese dictation preview (optional)**: Run `node connector/bys-connector.mjs install-dictation "<browser NativeMessagingHosts dir>"`, then select **MiniMax · 国内套餐** under **Settings → Voice (`语音`)**.

### Verify on a live page

- **Grounded reading & citations**: Open any article or one of the 7 on-demand sites (X, YouTube, Bilibili, GitHub, Xiaohongshu, Zhihu, flomo), ask *"Summarize the key claims and numbers on this page"*, and hover highlighted citations to verify them on the page.
- **Point-and-ask & in-page guidance**: Press `Cmd+J` (`Ctrl+J`) on a page to type or dictate beside your cursor, ask *"How do I do this?"* for hand-drawn on-page circles with one-click handoff, or press `Alt+T` to toggle inline translation.
- **Same-tab soft-yield**: Touch or edit a form field while the assistant is filling it to watch it yield the cursor immediately, let you steer from the edge capsule, and resume automatically once you finish.

---

## How It Works

By Your Side runs entirely inside Chrome as a Manifest V3 extension without a companion cloud backend. Privileged browser APIs stay inside the background Service Worker, while the stateful agent loop runs inside an extension Offscreen Document.

### System Architecture

```mermaid
flowchart LR
  subgraph Web["WebSurface (Untrusted Page)"]
    DOM["Page DOM & Selection Bar"]
  end

  subgraph Browser["Chrome Extension (Manifest V3)"]
    subgraph Panel["PanelSandbox"]
      SP["Side Panel & Settings"]
      SBX["Offline CSP Sandboxes"]
    end

    subgraph Host["BrowserHost (Service Worker)"]
      SW["Execution Mediator"]
      GATE["ControlGate & Guards"]
    end

    subgraph Runtime["AgentRuntime (Offscreen)"]
      LOOP["Durable Agent Loop"]
      STORE["Local Storage · IndexedDB · OPFS"]
    end
  end

  subgraph External["External Providers"]
    LLM["Model & Voice APIs"]
  end

  SP <-->|"Runtime port"| SW
  SP <-->|"postMessage"| SBX
  SW <-->|"Uplink protocol"| LOOP
  LOOP <--> STORE
  SW --> GATE
  GATE <-->|"Scripting & CDP"| DOM
  LOOP <-->|"HTTPS / WSS"| LLM
```

### Agent Execution and Control Loop

Every tool call passes through effect classification (`shared/effect-policy.ts`) before touching a tab. Read-only observations run directly; state-changing actions must hold active turn and tab ownership, pass confirmation or payment guards, and report observed DOM effects back to the loop.

```mermaid
sequenceDiagram
  actor User
  participant Panel as Side Panel
  participant Agent as Offscreen Agent
  participant Host as Service Worker (ControlGate)
  participant Tab as Target Tab

  User->>Panel: Prompt or voice instruction
  Panel->>Agent: ClientMessage (task + tab context)
  Agent->>Host: Read tool (snapshot / page_text / read_element)
  Host->>Tab: Extract structured snapshot & wrap as untrusted
  Tab-->>Agent: Wrapped page observation
  Agent->>Host: Write tool (fill / click / navigate / fetch)
  Host->>Host: Check ControlGate, tab ownership & restricted-page policy
  alt Outbound send or non-search POST
    Host->>Panel: Pause & request user confirmation
    User-->>Host: Approve or Decline (Esc)
  else Payment / checkout control
    Host->>Tab: Highlight button & stop before click
    Host-->>Agent: HeldReason = "pay" (manual click required)
  else Authorized page action
    Host->>Tab: Dispatch input + read back field/DOM effect
    Tab-->>Host: Verified effect + undo snapshot (if form fill)
    Host-->>Panel: Action receipt (name · duration · undo link)
    Host-->>Agent: Structured tool result
  end
  Agent-->>Panel: Grounded answer + verifiable source highlights
```

---

## Safety & Control

Because By Your Side operates inside your signed-in browser, all visited web content, DOM attributes, screenshots, downloads, and model-generated UI code are treated as **untrusted input**. See [`SECURITY_MODEL.md`](./SECURITY_MODEL.md) for the full threat model and component boundaries.

### Enforced Technical Controls

- **Read vs. write gating (`shared/effect-policy.ts`, `shared/control.ts`)**: Declarative read tools (`snapshot`, `page_text`, `read_element`, `video_captions`, `screenshot`) are separated from write tools (`click`, `fill`, `navigate`, `upload_file`, `cdp`, and authenticated `fetch`). Every write operation checks turn identity and `TabOwnership` ownership before dispatch.
- **Send and mutating-request confirmation (`extension/src/background/send-confirm.ts`, `shared/request-confirm.ts`)**: Clicking send, publish, submit, or delete buttons or issuing non-search `POST` requests pauses execution, highlights the target on the page, and waits for explicit approval in the Side Panel. Pressing `Escape` or declining blocks alternative retry paths (Enter key, script submission, other buttons) for the remainder of that turn.
- **Hard stop before payment (`extension/src/background/pay-stop.ts`)**: The extension refuses to click payment or checkout buttons. It brings the tab forward, outlines the button on the page, and hands the final click to you.
- **Immediate cancellation, takeover, and same-tab soft-yield**: Pressing Stop or formally taking over a tab immediately invalidates the old turn's dispatch token so late model callbacks cannot fire stale browser actions; cancellation and takeover invariants are checked with bounded verification and 10,000-trace simulation in Quint (`scripts/formal/`). Separate from `ControlGate`, same-tab soft-yield (`shared/soft-yield.ts`) immediately yields the virtual cursor and pauses the next write action whenever you touch the active tab, resuming cleanly once you finish.
- **Offline CSP sandboxes (`extension/manifest.json`, `sandbox-offline.ts`)**: Generated answer UIs, charts, and mini-apps run in MV3 sandbox pages with `connect-src 'none'`, `frame-src 'none'`, `worker-src 'none'`, `form-action 'none'`, and WebRTC disabled. Generated code cannot access Chrome extension APIs or make network calls; in-answer mini-tools only trigger page operations after a user click.
- **Restricted browser surfaces (`shared/restricted-page.ts`)**: The agent cannot read or script `chrome://`, `chrome-extension://`, `devtools://`, `view-source:`, `about:` (other than `about:blank`), or Chrome Web Store pages.

### Reversibility and Undo Scope

- **Supported**: Unsubmitted form fills (`extension/src/sidepanel/fill-undo.ts`) can be reverted in one click as long as you stay on the page and have not submitted the form (excluding password inputs and rich-text editors, which are noted explicitly). Full-page inline translation (`Alt+T`) toggles cleanly back to original text, and memory edits can be restored from the memory drawer.
- **Not reversible by the extension**: Once a form is submitted, a message is sent, or a server-side mutation completes, the extension cannot undo remote state.

### Data Handling and Known Security Limits

See [`PRIVACY.md`](./PRIVACY.md) for the full user data and privacy policy (Chinese).

- **Local storage**: Provider credentials, conversations, learned site operations, attached files, and sanitized traces (`shared/trace-sanitize.ts`) are stored locally inside your Chrome profile (`chrome.storage.local`, IndexedDB, and OPFS). Memory backups exported to disk leave extension storage and should be treated as sensitive files.
- **External model providers**: To answer questions or plan actions, relevant page excerpts, screenshots, prompts, and tool results are transmitted over HTTPS/WSS (`credentials: "omit"`) to whichever model and voice providers you configure.
- **Open risks**:
  - Indirect prompt injection from hostile webpage content remains a live risk class for all browser agents; untrusted-content wrapping (`shared/untrusted.ts`) and system-prompt rules reduce risk as defense in depth, not absolute isolation.
  - Background fetch address-space enforcement under local proxy configurations (where Chrome may classify connections as `unknown` or drop `targetAddressSpace` on `new Request(existingRequest)`) is still under active compatibility engineering (`extension/src/AGENTS.md`).

---

## Development

### Repository Structure

| Path | Responsibility |
| --- | --- |
| [`agent/src/`](./agent/src) | Session management, durable agent loop, tool definitions, model routing, realtime voice, and local memory |
| [`extension/src/background/`](./extension/src/background) | Privileged MV3 Service Worker, CDP/scripting execution, tab ownership, send confirmation, and payment stop |
| [`extension/src/inproc/`](./extension/src/inproc) | Offscreen Document host bridging `agent/` to browser storage (IndexedDB/OPFS), OAuth/API providers, and push-to-talk audio |
| [`extension/src/sidepanel/`](./extension/src/sidepanel) | Side Panel UI, streaming answer cards, verifiable source highlights, fill-undo controls, and sandbox hosts |
| [`extension/src/content/`](./extension/src/content) | In-page selection bar, margin annotation cards, inline translation, visual cursor/marks, and push-to-talk keys |
| [`extension/src/settings/`](./extension/src/settings) | Provider connections, Main/Fast/Backup model role guardrails, plugins, dictation, and voice settings |
| [`connector/`](./connector) | Native Messaging connector (Claude Code/Codex MCP delegation, Antigravity ACP host, macOS live Chinese dictation) |
| [`shared/`](./shared) | Host-agnostic protocol schemas, `ControlGate`, `SoftYieldController`, tool effect policy, request classification, and trace sanitization |
| [`scripts/checks/`](./scripts/checks) | Architecture boundary, complexity, zero-comment, UI style/motion token, copy, and contributor checks |
| [`scripts/formal/`](./scripts/formal) | Quint formal state models (`page-control.qnt`, `send-confirm.qnt`) for cancellation, takeover, and confirmation invariants |
| [`scripts/acceptance/`](./scripts/acceptance) | Real-extension end-to-end acceptance runner in isolated Chrome instances |
| [`eval/`](./eval) | Benchmark task suites (`tasks.jsonl`, `duplex.jsonl`, `tasks/browser-perf-replay.json`) and evaluation harnesses |

### Common Commands

```bash
# Build unpacked extension into extension/dist/
npm run build

# Run static typechecking across extension and agent workspaces
npm run typecheck

# Run default code quality gate (contributor allowlist, hardcoded-matching, zero-comment rule, complexity, typecheck, build)
npm run check:code

# Run full static gate (adds copy, UI style/motion token, and architecture boundary checks; matches CI Quality workflow)
npm run check:all

# Run deterministic fake-clock & property simulations (*.sim.ts)
npm run sim

# Run Quint formal verification of cancellation & tab-takeover invariants (verify | simulate | negative | witness)
npm run formal -- verify

# Check the shared import boundary across the build graph, including the negative control.
npm run formal -- shared
npm run formal -- shared --negative

# Check settings drafts and the stale-reply counterexample with TLC (set TLA2TOOLS_JAR to the tools jar).
npm run formal -- draft

# Inspect local test environment, model auth status, test sites, and worktrees
npm run lab -- env

# Run headless real-extension smoke test or a specific acceptance case
npm run smoke
npm run lab -- case security-fetch-isolation security-mini-apps security-content

# Reload the extension in a running development browser
npm run reload:ext
```

### Worktrees and Deeper Docs

- Use `npm run task -- <branch-name>` to create an isolated Git worktree with dependencies wired up, and `npm run lines` to inspect active worktrees.
- New to the code? Start with [`MAP.md`](./MAP.md) (Chinese): how one message travels through the system, a glossary, and known traps.
- Read [`AGENTS.md`](./AGENTS.md) for engineering conventions (including the strict no-comment policy allowing only `WHY:` and `SAFETY:` prefixes, and real-path testing standards) and [`extension/src/AGENTS.md`](./extension/src/AGENTS.md) for UI and design rules.
- Read [`SECURITY_MODEL.md`](./SECURITY_MODEL.md) for trust boundaries, sensitive assets, and security review rules.

---

## Limitations & Roadmap

### Current Limitations

- **Desktop Chromium browsers only**: Relies on Chrome Manifest V3 `sidePanel`, `offscreen`, and `debugger` APIs (desktop Chrome `120+` and compatible Chromium browsers). Mobile and non-Chromium browsers are not supported.
- **Chinese-first UI labels in `v0.3.0`**: Built-in menus, confirmation prompts, and settings pages are currently written in Simplified Chinese, even though the agent can read and reply in English or other languages.
- **Browser-protected pages**: Chrome blocks extensions from reading or acting on `chrome://` pages, other extensions, DevTools, and the Chrome Web Store; for those screens, you have to paste text or a screenshot manually.
- **Complex canvas and custom editors**: Canvas-only apps (such as spreadsheets or WebGL boards) expose limited DOM semantics and rely on screenshot/coordinate fallbacks; rich-text editors do not support one-click form-fill undo.
- **User-supplied model credentials**: No hosted free tier is bundled; you bring your own OAuth subscription or API key.

### Active Engineering Directions

Based on ongoing work in the codebase and issue tracker (with no fixed release dates):
- **Proxy-compatible network address-space isolation**: Preserving public-network-only constraints for background fetches when local proxies cause Chrome to label destinations as `unknown`.
- **Side Panel accessibility**: Adding enforced accessibility regression checks for the side panel.
- **Replay-driven UX & reliability climbing**: Using real-path trace review (`self-use:review`) and paired evaluation (`npm run climb`) to tighten recovery when dynamic pages redraw mid-action.

---

## Contributing & License

### Contributing

1. **Bug reports**: Open a GitHub Issue describing what happened from a user perspective, the target URL (if public), the model provider used, and how to reproduce it.
2. **Feature proposals**: Align on the user problem and expected behavior in an Issue before opening a large pull request.
3. **Pull requests**:
   - Keep changes modular and run `npm run check:code` (plus `npm run check:ui` / `npm run check:copy` when touching UI or text) before submitting.
   - Code comments are stripped by `npm run check:comments` unless prefixed with `WHY:` (non-obvious browser/protocol/security constraints) or `SAFETY:` (narrow typed DOM/library casts).
   - End-to-end fixes should be verified through real extension paths (`npm run lab`) rather than synthetic mocks; see [`AGENTS.md`](./AGENTS.md) for details.

### License

No root `LICENSE` file is currently published in this repository (`"private": true` in `package.json`). Under standard GitHub terms, source code without an explicit license grants no permission for redistribution or commercial reuse beyond viewing and forking on GitHub until the maintainer publishes a license.

License notices for third-party open-source assets bundled into the extension build (such as OpenUI, Lobe Icons, Caveat font, and Voice Orbs) are located in [`extension/licenses/`](./extension/licenses/) and `extension/src/vendor/openui/LICENSE`.
