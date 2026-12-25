# By-Your-Side Security Model

## Trust Boundaries & Untrusted Inputs
Manifest V3 Chrome extension running inside the user's signed-in browser (privileged Service Worker + Offscreen Agent runtime; no hosted backend). All visited webpage DOM/text/media, attachments, model outputs/tool args, network responses/redirects, generated sandbox UI code, and imported backups are **untrusted input**.

## Stable Finding Components
Tag security findings with one `Component` (specific `ProviderAuth` / `LocalData` files take precedence over broad runtime paths):
- `BrowserHost`: `extension/src/background/**`, `shared/control.ts`, `shared/effect-policy.ts`, `shared/request-confirm.ts`
- `AgentRuntime`: `agent/src/**`, `extension/src/inproc/**` (except `ProviderAuth`/`LocalData`), `shared/protocol.ts`
- `WebSurface`: `extension/src/content/**`, `content_scripts` in `extension/manifest.json`
- `PanelSandbox`: `extension/src/sidepanel/**`, `extension/*sandbox.html`, `extension/mini-app.html`, `extension/answer-ui.html`
- `ProviderAuth`: `extension/src/settings/**`, `extension/src/shared/connections.ts`, `extension/src/inproc/{shared,model-runtime,provider-gate,codex-catalog,antigravity}.ts`, `extension/src/inproc/voice/**`, `agent/src/realtime-voice*`
- `LocalData`: `agent/src/{memory-*,*persistence}.ts`, `extension/src/inproc/*{idb,storage,opfs}*.ts`, `extension/src/{shared,background}/memory-backup.ts`, `extension/src/shared/trace-store.ts`, `shared/trace-sanitize.ts`
- `BuildOps`: `package*.json`, `*/package.json`, `scripts/**`, `eval/**`, `.github/**`

## Assets, Attacker Scope & Severity Policy
- Equal protection across all assets: provider API keys/OAuth tokens, signed-in site authority & private page data, consequential user actions (messages/submissions/payments), conversations, memory, backups, audio, and diagnostic exports.
- Zero attacker exclusions and zero accepted-risk waivers (local OS/profile actors and hostile extensions retain their precondition assessments). In-answer mini-tools read only the current page until an explicit user click.
- Owner-provided fact (2026-12-25): when the network runs through a proxy and Chrome cannot tell where a public name leads, background GET reads go ahead without asking. Literal local/private addresses stay blocked, names seen to lead to this computer or the home network still ask, and every POST still asks.
- Retain scanner severities unless an explicit owner-provided fact justifies adjustment; never downgrade based on inferred deployment or defense-in-depth prompt rules.
