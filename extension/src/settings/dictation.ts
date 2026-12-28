import { openRealtimeDictation } from "../shared/dictation-realtime.js";
import { DICTATION_CONFIG_KEY, DICTATION_KEY_PREFIX, DICTATION_PROVIDERS, isDictationProvider, MINIMAX_CONNECTION_KEY, MINIMAX_CONNECTION_NOTES, readDictationSettings, readMiniMaxConnection, readVoiceDictationKey, type DictationProvider } from "../shared/dictation-config.js";
import { dictationWav, transcribeDictation } from "../shared/dictation-service.js";
import { createRevisionTracker } from "./draft-revision.js";

export const dictationSettingsView = `
  <section class="sx" aria-labelledby="dictation-title">
    <div class="sx-head"><h2 id="dictation-title">听写</h2><p class="sx-sub">用麦克风把语音转成文字，确认后由你发送。</p></div>
    <div class="surface rows">
      <label class="row"><span class="row-main"><span class="row-title">识别服务</span><span id="dictation-description" class="row-desc"></span></span><span class="row-ctl"><select id="dictation-provider" class="sel" aria-label="语音转文字识别服务">${Object.entries(DICTATION_PROVIDERS).map(([id, info]) => `<option value="${id}">${info.name}</option>`).join("")}</select></span></label>
      <label id="dictation-source-row" class="row" hidden><span class="row-main"><span class="row-title">密钥来源</span><span id="dictation-key-source-note" class="row-desc"></span></span><span class="row-ctl"><select id="dictation-key-source" class="sel" aria-label="听写密钥来源"><option value="own">单独填写</option><option value="voice">沿用语音对话密钥</option></select></span></label>
      <div id="dictation-plan-row" class="row" hidden><span class="row-main"><span class="row-title">密钥</span><span id="dictation-plan-note" class="row-desc"></span></span><span class="row-ctl"><button id="dictation-plan-connect" type="button" class="btn">去连接</button></span></div>
      <label id="dictation-key-row" class="row" hidden><span class="row-main"><span id="dictation-key-label" class="row-title">识别服务密钥</span><span class="row-desc">仅用于左侧麦克风。留空并保存可清除已存密钥。</span></span><span class="row-ctl"><input id="dictation-key" class="d-input" type="password" autocomplete="off" spellcheck="false" aria-label="语音转文字密钥" /></span></label>
      <div class="row"><span class="row-main"><span id="dictation-test-note" class="row-desc"></span></span><span class="row-ctl"><button id="dictation-test" type="button" class="btn">测试连接</button><button id="dictation-save" type="button" class="btn btn-primary">保存</button></span></div>
    </div>
    <p id="dictation-status" class="settings-status" role="status" aria-live="polite"></p>
  </section>`;

export async function mountDictationSettings(): Promise<void> {
  const provider = document.querySelector<HTMLSelectElement>("#dictation-provider")!;
  const source = document.querySelector<HTMLSelectElement>("#dictation-key-source")!;
  const key = document.querySelector<HTMLInputElement>("#dictation-key")!;
  const test = document.querySelector<HTMLButtonElement>("#dictation-test")!;
  const save = document.querySelector<HTMLButtonElement>("#dictation-save")!;
  const status = document.getElementById("dictation-status")!;
  let selected: DictationProvider = "chrome";
  const revisions = createRevisionTracker();
  let savePhase: "editing" | "saving" | "conflict" = "editing";
  let request: AbortController | undefined;
  const drafts = new Map<DictationProvider, string>();
  const originalKeys = new Map<DictationProvider, string>();
  const changedKeys = new Set<DictationProvider>();
  let savedProvider: DictationProvider = "chrome";
  let savedSource = "own";
  const ownKey = () => selected !== "chrome" && selected !== "minimax-cn" && !(selected === "stepfun-realtime" && source.value === "voice");
  const report = (text: string, tone = "") => { status.textContent = text; status.dataset.tone = tone; };
  const markUnsaved = () => { status.dataset.unsaved = String(selected !== savedProvider || source.value !== savedSource || changedKeys.size > 0); };
  const cancel = () => { request?.abort(); request = undefined; test.disabled = false; revisions.advance(); };
  const render = () => {
    document.getElementById("dictation-description")!.textContent = DICTATION_PROVIDERS[selected].description;
    document.getElementById("dictation-source-row")!.hidden = selected !== "stepfun-realtime";
    document.getElementById("dictation-plan-row")!.hidden = selected !== "minimax-cn";
    document.getElementById("dictation-key-row")!.hidden = !ownKey();
    document.getElementById("dictation-key-label")!.textContent = selected === "stepfun" ? "Step Plan 密钥" : selected === "stepfun-realtime" ? "Realtime 3 密钥（按量）" : "硅基流动 API 密钥";
    document.getElementById("dictation-test-note")!.textContent = selected === "chrome" ? "检查浏览器支持和麦克风权限；识别服务需实际说话验证。" : selected === "stepfun-realtime" ? "测试只检查连接与听写配置，不录音、不请求回答。按服务商规则计费。" : "测试会发送一小段静音，不录制麦克风；可能消耗少量额度。";
  };
  const loadKey = async () => {
    const mine = revisions.current();
    const value: unknown = (await chrome.storage.local.get(`${DICTATION_KEY_PREFIX}${selected}`))[`${DICTATION_KEY_PREFIX}${selected}`];
    if (!revisions.isCurrent(mine)) return;
    originalKeys.set(selected, typeof value === "string" ? value.trim() : "");
    key.value = drafts.get(selected) ?? (typeof value === "string" ? value : "");
  };
  provider.addEventListener("change", () => {
    if (!isDictationProvider(provider.value)) return;
    drafts.set(selected, key.value);
    cancel(); selected = provider.value; key.value = ""; report("尚未保存"); render(); markUnsaved(); void loadKey();
  });
  source.addEventListener("change", () => { cancel(); render(); report("尚未保存"); markUnsaved(); });
  key.addEventListener("input", () => {
    cancel(); drafts.set(selected, key.value);
    if (key.value.trim() === (originalKeys.get(selected) ?? "")) changedKeys.delete(selected);
    else changedKeys.add(selected);
    report("尚未保存"); markUnsaved();
  });
  test.addEventListener("click", async () => {
    cancel();
    const mine = revisions.current();
    const controller = new AbortController(); request = controller;
    test.disabled = true; report("正在测试连接…");
    try {
      if (selected === "chrome") {
        if (!("SpeechRecognition" in window) && !("webkitSpeechRecognition" in window)) throw new Error("当前浏览器不支持 Chrome 语音识别，请选择其他服务。");
        const permission = await navigator.permissions.query({ name: "microphone" as PermissionName });
        if (permission.state !== "granted") {
          await chrome.tabs.create({ url: chrome.runtime.getURL("voice-permission.html") });
          throw new Error("请在打开的页面允许麦克风，然后再次测试。");
        }
        if (revisions.markVerified(mine)) report("浏览器支持，麦克风已授权。请用左侧麦克风说一句话验证识别。", "ok");
      } else if (selected === "stepfun-realtime") {
        const credential = source.value === "voice" ? (await readVoiceDictationKey()).key : key.value;
        if (!credential.trim() && source.value === "voice") throw new Error("请先配置语音对话密钥，或改为单独填写密钥。");
        const connection = await openRealtimeDictation(credential, controller.signal, () => {}, () => {});
        connection.cancel();
        if (revisions.markVerified(mine)) report("Realtime 3 听写连接成功。请保存后用左侧麦克风试说一句。", "ok");
      } else {
        const minimax = selected === "minimax-cn" ? await readMiniMaxConnection() : null;
        if (!revisions.isCurrent(mine)) return;
        if (minimax && !minimax.key) throw new Error(`${MINIMAX_CONNECTION_NOTES[minimax.state]}先连接，或选择其他服务。`);
        await transcribeDictation(selected, minimax?.key ?? key.value, dictationWav([new ArrayBuffer(48_000)]), controller.signal);
        if (revisions.markVerified(mine)) report("连接成功。请保存后用左侧麦克风试说一句。", "ok");
      }
    } catch (error) {
      if (revisions.isCurrent(mine)) report(error instanceof Error ? error.message : "连接失败，请重试。", "err");
    } finally { if (revisions.isCurrent(mine)) { test.disabled = false; request = undefined; } }
  });
  save.addEventListener("click", async () => {
    const tested = revisions.isVerified();
    cancel();
    if (savePhase === "conflict") { report("其他窗口修改了语音转文字设置，请重新打开此页后再保存。", "err"); return; }
    savePhase = "saving";
    const controls = [save, provider, source, key, test];
    for (const control of controls) control.disabled = true;
    const revision = revisions.current();
    try {
      const minimax = selected === "minimax-cn" ? await readMiniMaxConnection() : null;
      if (!revisions.isCurrent(revision)) { report("设置已变化，请重新核对后保存。", "err"); return; }
      if (minimax && !minimax.key) { report(`没有保存。${MINIMAX_CONNECTION_NOTES[minimax.state]}`, "err"); return; }
      const values: Record<string, unknown> = { [DICTATION_CONFIG_KEY]: { provider: selected, keySource: source.value === "voice" ? "voice" : "own" } };
      if (ownKey()) values[`${DICTATION_KEY_PREFIX}${selected}`] = key.value.trim();
      await chrome.storage.local.set(values);
      if (ownKey()) {
        originalKeys.set(selected, key.value.trim());
        changedKeys.delete(selected);
      }
      savedProvider = selected; savedSource = source.value; markUnsaved();
      const message = ownKey() && !key.value.trim()
        ? "已保存并清除密钥。填写密钥后才能使用此服务。"
        : tested ? "已保存，下次点击左侧麦克风时生效。刚才的检查已通过，识别仍需试说。"
          : "已保存，下次点击左侧麦克风时生效。识别服务尚未验证。";
      report(changedKeys.size ? `${message} 其他服务的密钥修改仍未保存。` : message, "ok");
    } catch { report("保存失败，请重试。", "err"); }
    finally { for (const control of controls) control.disabled = false; savePhase = "editing"; }
  });
  const updateSourceNote = async () => {
    document.getElementById("dictation-key-source-note")!.textContent = (await readVoiceDictationKey()).description;
  };
  const updatePlanNote = async () => {
    const { state } = await readMiniMaxConnection();
    document.getElementById("dictation-plan-note")!.textContent = MINIMAX_CONNECTION_NOTES[state];
    document.getElementById("dictation-plan-connect")!.hidden = state === "plan";
  };
  document.getElementById("dictation-plan-connect")!.addEventListener("click", () => { location.hash = "connections"; });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && MINIMAX_CONNECTION_KEY in changes) {
      if (selected === "minimax-cn") { cancel(); report("MiniMax 连接有变化，请重新测试。"); }
      void updatePlanNote();
    }
    if (area === "local" && ("inproc_voice_key" in changes || "inproc_cred:stepfun" in changes)) { cancel(); void updateSourceNote(); }
    if (area !== "local" || savePhase === "saving" || !Object.keys(changes).some(name => name === DICTATION_CONFIG_KEY || name.startsWith(DICTATION_KEY_PREFIX))) return;
    cancel(); savePhase = "conflict";
    report("其他窗口修改了语音转文字设置，请重新打开此页查看。", "err");
  });
  addEventListener("pagehide", cancel);
  const initial = await readDictationSettings();
  if (revisions.current() === 0) {
    selected = initial.provider; savedProvider = initial.provider; savedSource = initial.keySource;
    provider.value = selected; source.value = initial.keySource; await loadKey(); render(); markUnsaved();
    report(selected !== "chrome" && !initial.key ? selected === "minimax-cn" ? "未就绪：没有可用的 MiniMax 套餐连接。连接后再试，或选择其他服务。" : "未就绪：缺少识别服务密钥。" : "识别服务尚未验证。可先测试，再用左侧麦克风试说一句。");
  }
  await updateSourceNote();
  await updatePlanNote();
}
