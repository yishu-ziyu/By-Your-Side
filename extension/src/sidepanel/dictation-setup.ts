import { createElement as icon, Check } from "lucide";
import { chooseMiniMaxDictation, DICTATION_CONFIG_KEY, DICTATION_KEY_PREFIX, DICTATION_PROVIDERS, MINIMAX_CONNECTION_NOTES, readMiniMaxConnection, readVoiceDictationKey, type DictationProvider } from "../shared/dictation-config.js";
import { openRealtimeDictation } from "../shared/dictation-realtime.js";
import { dictationWav, transcribeDictation } from "../shared/dictation-service.js";
import { plainError } from "../../../shared/user-facing.js";

type SetupProvider = Exclude<DictationProvider, "chrome">;

const ORDER: SetupProvider[] = ["stepfun-realtime", "stepfun", "minimax-cn", "siliconflow"];

const INFO: Record<SetupProvider, { desc: string; keyLabel: string; placeholder: string; testNote: string }> = {
  "stepfun-realtime": {
    desc: "边说边出字，只转写、不回答。使用按量实时语音额度，不走 Step Plan。",
    keyLabel: "Realtime 3 密钥（按量）",
    placeholder: "粘贴 Realtime 3 密钥",
    testNote: "测试只检查连接与听写配置，不录音、不请求回答。按服务商规则计费。",
  },
  stepfun: {
    desc: "支持中文，说完出字。使用 Step Plan 套餐。",
    keyLabel: "Step Plan 密钥",
    placeholder: "粘贴 Step Plan 密钥",
    testNote: "测试会发送一小段静音，不录制麦克风；可能消耗少量额度。",
  },
  "minimax-cn": {
    desc: "支持中文，说完出字。录音发给 MiniMax，计入套餐用量。",
    keyLabel: "",
    placeholder: "",
    testNote: "测试会发送一小段静音，不录制麦克风；计入少量套餐用量。套餐额度用完后，可能扣你买过的积分包。",
  },
  siliconflow: {
    desc: "支持普通话和粤语，说完出字。按服务商规则计费。",
    keyLabel: "硅基流动 API 密钥",
    placeholder: "粘贴硅基流动 API 密钥",
    testNote: "测试会发送一小段静音，不录制麦克风；可能消耗少量额度。",
  },
};

const isSetupProvider = (value: DictationProvider): value is SetupProvider => value !== "chrome";
const reduceMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const CLOSE_WAIT = 260;
const CONFIRM_WAIT = 560;

export interface DictationSetupHost {
  app: HTMLElement;
  mountCard: (el: HTMLElement) => void;
  scrollToEnd: () => void;
  retry: () => void;
  notice: (text: string) => void;
}

export function mountDictationSetup(host: DictationSetupHost) {
  let cardEl: HTMLElement | null = null;
  let sheetEl: HTMLElement | null = null;
  let cardSeq = 0;

  const makeButton = (label: string, primary: boolean): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = primary ? "btn-primary" : "btn-quiet";
    b.textContent = label;
    return b;
  };

  const clearCard = (): void => {
    cardSeq += 1;
    cardEl?.remove();
    cardEl = null;
  };

  const showCard = (title: string, body: string, actions: HTMLButtonElement[]): void => {
    clearCard();
    const card = document.createElement("section");
    card.className = "msg error-card dictation-setup-card";
    card.setAttribute("role", "alert");
    const head = document.createElement("strong");
    head.textContent = title;
    const text = document.createElement("p");
    text.textContent = body;
    const row = document.createElement("div");
    row.className = "error-card-actions";
    row.append(...actions);
    card.append(head, text, row);
    cardEl = card;
    host.mountCard(card);
    host.scrollToEnd();
  };

  const switchToVoice = async (button: HTMLButtonElement): Promise<void> => {
    button.disabled = true;
    try {
      await chrome.storage.local.set({ [DICTATION_CONFIG_KEY]: { provider: "stepfun-realtime", keySource: "voice" } });
    } catch {
      button.disabled = false;
      host.notice("保存失败，请重试。");
      return;
    }
    clearCard();
    host.retry();
  };

  const showChromeUnavailable = async (): Promise<void> => {
    const mine = ++cardSeq;
    const [voice, minimax] = await Promise.all([readVoiceDictationKey().catch(() => ({ key: "" })), readMiniMaxConnection().catch(() => ({ key: "" }))]);
    if (mine !== cardSeq) return;
    const title = "Chrome 语音识别没连上";
    if (minimax.key) {
      const use = makeButton("改用 MiniMax…", true);
      use.addEventListener("click", () => { void openSheet("minimax-cn", use); });
      const other = makeButton("其他服务", false);
      other.addEventListener("click", () => { void openSheet("stepfun-realtime", other); });
      const second = makeButton(voice.key.trim() ? "改用阶跃星辰 · Realtime 3" : "重试", false);
      second.addEventListener("click", () => {
        if (voice.key.trim()) { void switchToVoice(second); return; }
        clearCard();
        host.retry();
      });
      showCard(title, "Chrome 自带识别需要联网，现在连不上。你已连接 MiniMax 国内套餐，不用再填密钥，确认后就能改用它。", [use, second, other]);
      return;
    }
    if (voice.key.trim()) {
      const use = makeButton("改用阶跃星辰 · Realtime 3", true);
      use.addEventListener("click", () => { void switchToVoice(use); });
      const setup = makeButton("配置其他服务", false);
      setup.addEventListener("click", () => { void openSheet("stepfun-realtime", setup); });
      showCard(title, "Chrome 自带识别需要联网，现在连不上。可以直接用你已配好的阶跃星辰密钥。", [use, setup]);
      return;
    }
    const setup = makeButton("配置识别服务", true);
    setup.addEventListener("click", () => { void openSheet("stepfun-realtime", setup); });
    const again = makeButton("重试", false);
    again.addEventListener("click", () => {
      clearCard();
      host.retry();
    });
    showCard(title, "Chrome 自带识别需要联网，现在连不上。换一个识别服务，配一次以后都能用。", [setup, again]);
  };

  const showMissingKey = (provider: DictationProvider, keySource: string): void => {
    if (!isSetupProvider(provider)) return;
    if (provider === "minimax-cn") {
      const connect = makeButton("去连接 MiniMax", true);
      connect.addEventListener("click", () => void chrome.runtime.openOptionsPage());
      const other = makeButton("其他服务", false);
      other.addEventListener("click", () => { void openSheet("stepfun-realtime", other); });
      showCard("用不了已选的 MiniMax", "语音转文字选了 MiniMax 国内套餐，但现在没有可用的套餐连接。没有替你换成别的服务。", [connect, other]);
      return;
    }
    const actions: HTMLButtonElement[] = [];
    const fix = makeButton("填写密钥", true);
    fix.addEventListener("click", () => { void openSheet(provider, fix); });
    actions.push(fix);
    if (provider === "stepfun-realtime" && keySource === "voice") {
      showCard("还没配置语音对话密钥", "语音转文字选了沿用语音对话的密钥，语音对话还没配置阶跃星辰密钥。也可以直接给听写单独填一个。", actions);
      return;
    }
    showCard("还差一个识别服务密钥", `语音转文字已选「${DICTATION_PROVIDERS[provider].name}」，还没填密钥。填上后就能用。`, actions);
  };

  const openSheet = async (initial: SetupProvider, opener: HTMLElement | null): Promise<void> => {
    host.app.querySelector("#key-sheet:not(.is-open)")?.remove();
    if (sheetEl || host.app.querySelector("#key-sheet")) return;
    const readMiniMax = () => readMiniMaxConnection().catch(() => ({ state: "missing" as const, key: "" }));
    const [voice, connected] = await Promise.all([readVoiceDictationKey().catch(() => ({ key: "" })), readMiniMax()]);
    let minimax = connected;
    if (sheetEl || host.app.querySelector("#key-sheet")) return;
    const voiceKey = voice.key.trim();
    let selected: SetupProvider = initial;
    let keySource: "own" | "voice" = selected === "stepfun-realtime" && voiceKey ? "voice" : "own";
    let phase: "idle" | "testing" | "success" = "idle";
    let seq = 0;
    let request: AbortController | null = null;
    const drafts = new Map<SetupProvider, string>();

    const sheet = document.createElement("section");
    sheet.id = "key-sheet";
    sheet.className = "ds-sheet";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-label", "配置识别服务");
    sheet.setAttribute("aria-modal", "true");
    const options = ORDER.map(id => `<button type="button" class="ds-option" role="radio" aria-checked="false" data-provider="${id}" tabindex="-1"><span class="ds-radio" aria-hidden="true"></span><span class="ds-option-main"><span class="ds-option-name">${DICTATION_PROVIDERS[id].name}</span><span class="ds-option-desc">${INFO[id].desc}</span></span></button>`).join("");
    sheet.innerHTML = `<span class="key-sheet-grab" aria-hidden="true"></span>
      <div class="ds-head">
        <h3>配置识别服务</h3>
        <p class="key-sheet-note">选一项服务。启用后自动重新开始听写。</p>
      </div>
      <div class="ds-options" role="radiogroup" aria-label="识别服务">${options}</div>
      <div id="ds-key-field" class="ds-key-field">
        <div class="ds-key-head">
          <label id="ds-key-label" class="ds-key-label" for="key-sheet-input"></label>
          <button type="button" id="ds-use-voice-key" class="key-sheet-link" hidden>用回语音对话密钥</button>
        </div>
        <input id="key-sheet-input" type="password" autocomplete="off" spellcheck="false" placeholder="" aria-label="识别服务密钥">
      </div>
      <div id="ds-voice-row" class="ds-note-row" hidden>
        <span>沿用语音对话密钥（已保存）</span>
        <button type="button" class="key-sheet-link" data-act="own-key">改为单独填写</button>
      </div>
      <p class="ds-note" id="ds-note"></p>
      <div class="key-sheet-actions">
        <button type="button" id="key-sheet-test" class="btn-primary">测试并启用</button>
        <button type="button" id="key-sheet-close" class="btn-quiet">取消</button>
      </div>
      <div id="key-sheet-status" role="status" aria-live="polite"></div>`;
    const optionEls = [...sheet.querySelectorAll<HTMLButtonElement>(".ds-option")];
    const group = sheet.querySelector<HTMLElement>(".ds-options")!;
    const keyField = sheet.querySelector<HTMLElement>("#ds-key-field")!;
    const keyLabel = sheet.querySelector<HTMLElement>("#ds-key-label")!;
    const input = sheet.querySelector<HTMLInputElement>("#key-sheet-input")!;
    const useVoiceBtn = sheet.querySelector<HTMLButtonElement>("#ds-use-voice-key")!;
    const voiceRow = sheet.querySelector<HTMLElement>("#ds-voice-row")!;
    const ownKeyBtn = sheet.querySelector<HTMLButtonElement>('[data-act="own-key"]')!;
    const note = sheet.querySelector<HTMLElement>("#ds-note")!;
    const testBtn = sheet.querySelector<HTMLButtonElement>("#key-sheet-test")!;
    const closeBtn = sheet.querySelector<HTMLButtonElement>("#key-sheet-close")!;
    const status = sheet.querySelector<HTMLElement>("#key-sheet-status")!;

    const clearStatus = (): void => { status.replaceChildren(); delete status.dataset.tone; };
    const setStatus = (text: string, tone = "", check = false): void => {
      status.replaceChildren();
      status.dataset.tone = tone;
      if (check) status.append(icon(Check), document.createTextNode(text));
      else status.textContent = text;
    };
    const shared = () => selected === "stepfun-realtime" && keySource === "voice" && Boolean(voiceKey);
    const busy = () => phase !== "idle";

    const render = (): void => {
      const info = INFO[selected];
      for (const option of optionEls) {
        const on = option.dataset.provider === selected;
        option.setAttribute("aria-checked", String(on));
        option.tabIndex = on ? 0 : -1;
        option.disabled = busy();
      }
      const useShared = shared();
      keyField.hidden = useShared || selected === "minimax-cn";
      voiceRow.hidden = !useShared;
      if (selected === "minimax-cn") {
        note.textContent = minimax.key ? `${MINIMAX_CONNECTION_NOTES.plan}${info.testNote}` : MINIMAX_CONNECTION_NOTES[minimax.state];
      } else if (useShared) {
        note.textContent = `沿用语音对话里的阶跃星辰密钥，不用再填写。${info.testNote}`;
      } else {
        keyLabel.textContent = info.keyLabel;
        input.placeholder = info.placeholder;
        input.value = drafts.get(selected) ?? "";
        input.disabled = busy();
        useVoiceBtn.hidden = !(selected === "stepfun-realtime" && Boolean(voiceKey));
        note.textContent = `${info.testNote} 密钥只存在这个浏览器里。`;
      }
      testBtn.disabled = busy();
      testBtn.textContent = phase === "testing" ? "正在测试…" : phase === "success" ? "已连接" : selected === "minimax-cn" && !minimax.key ? "去连接 MiniMax" : "测试并启用";
      closeBtn.textContent = phase === "idle" ? "取消" : "关闭";
    };

    const close = (restoreFocus: boolean): void => {
      if (sheetEl !== sheet) return;
      if (phase === "success") {
        finish();
        return;
      }
      seq += 1;
      request?.abort();
      request = null;
      phase = "idle";
      sheetEl = null;
      sheet.classList.remove("is-open");
      if (reduceMotion()) sheet.remove();
      else setTimeout(() => sheet.remove(), CLOSE_WAIT);
      if (!restoreFocus) return;
      const target = opener?.isConnected ? opener : document.getElementById("input");
      target?.focus({ preventScroll: true });
    };

    const finish = (): void => {
      seq += 1;
      request = null;
      sheetEl = null;
      sheet.classList.remove("is-open");
      if (reduceMotion()) sheet.remove();
      else setTimeout(() => sheet.remove(), CLOSE_WAIT);
      clearCard();
      host.retry();
    };

    const choose = (id: SetupProvider): void => {
      if (busy() || id === selected) return;
      selected = id;
      keySource = id === "stepfun-realtime" && voiceKey ? "voice" : "own";
      clearStatus();
      render();
    };

    const askAgain = (current: typeof minimax): void => {
      minimax = current;
      request = null;
      phase = "idle";
      render();
      setStatus(current.key ? "MiniMax 连接刚才换过，还没有启用。要用现在的连接，请再点一次「测试并启用」。" : "MiniMax 连接现在不能用，还没有启用。重新连接，或选其他服务。", "err");
    };

    const submit = async (): Promise<void> => {
      if (busy() || sheetEl !== sheet) return;
      const id = selected;
      if (id === "minimax-cn" && !minimax.key) { close(false); void chrome.runtime.openOptionsPage(); return; }
      const useShared = shared();
      const key = id === "minimax-cn" ? minimax.key : useShared ? voiceKey : (drafts.get(id) ?? "").trim();
      if (!useShared && !key) {
        setStatus("先粘贴密钥，再测试连接。", "err");
        input.focus();
        return;
      }
      const mine = ++seq;
      phase = "testing";
      clearStatus();
      render();
      setStatus("正在测试连接…");
      const controller = new AbortController();
      request = controller;
      if (id === "minimax-cn") {
        const current = await readMiniMax();
        if (mine !== seq || sheetEl !== sheet) return;
        if (current.key !== key) { askAgain(current); return; }
      }
      try {
        if (id === "stepfun-realtime") {
          const connection = await openRealtimeDictation(key, controller.signal, () => {}, () => {});
          connection.cancel();
        } else {
          await transcribeDictation(id, key, dictationWav([new ArrayBuffer(48_000)]), controller.signal);
        }
      } catch (error) {
        if (mine !== seq || sheetEl !== sheet) return;
        if (request === controller) request = null;
        phase = "idle";
        render();
        setStatus(`连接失败：${plainError(error, "再试一次。")}`, "err");
        if (!useShared) input.focus();
        return;
      }
      if (mine !== seq || sheetEl !== sheet) return;
      if (request === controller) request = null;
      const values: Record<string, unknown> = { [DICTATION_CONFIG_KEY]: { provider: id, keySource: id === "stepfun-realtime" && useShared ? "voice" : "own" } };
      if (!(id === "stepfun-realtime" && useShared)) values[`${DICTATION_KEY_PREFIX}${id}`] = key;
      try {
        if (id !== "minimax-cn") await chrome.storage.local.set(values);
        else if (!await chooseMiniMaxDictation(key)) {
          const current = await readMiniMax();
          if (mine === seq && sheetEl === sheet) askAgain(current);
          return;
        }
      } catch {
        if (mine !== seq || sheetEl !== sheet) return;
        phase = "idle";
        render();
        setStatus("保存失败，请重试。", "err");
        return;
      }
      if (mine !== seq || sheetEl !== sheet) return;
      phase = "success";
      render();
      setStatus(`连接成功，已切换到${DICTATION_PROVIDERS[id].name}。`, "ok", true);
      setTimeout(() => { if (mine === seq && sheetEl === sheet) finish(); }, CONFIRM_WAIT);
    };

    sheet.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      close(true);
    });
    group.addEventListener("keydown", (event) => {
      if (busy()) return;
      const dir = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
      if (!dir) return;
      event.preventDefault();
      const next = ORDER[(ORDER.indexOf(selected) + dir + ORDER.length) % ORDER.length]!;
      choose(next);
      optionEls.find(o => o.dataset.provider === next)?.focus();
    });
    for (const option of optionEls) {
      option.addEventListener("click", () => {
        const id = option.dataset.provider;
        if (id === "stepfun-realtime" || id === "stepfun" || id === "minimax-cn" || id === "siliconflow") choose(id);
      });
    }
    input.addEventListener("input", () => {
      if (busy()) return;
      drafts.set(selected, input.value);
      if (status.textContent) clearStatus();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        void submit();
      }
    });
    useVoiceBtn.addEventListener("click", () => {
      if (busy()) return;
      keySource = "voice";
      clearStatus();
      render();
    });
    ownKeyBtn.addEventListener("click", () => {
      if (busy()) return;
      keySource = "own";
      clearStatus();
      render();
      input.focus();
    });
    testBtn.addEventListener("click", () => { void submit(); });
    closeBtn.addEventListener("click", () => close(true));

    render();
    sheetEl = sheet;
    host.app.append(sheet);
    requestAnimationFrame(() => {
      sheet.classList.add("is-open");
      const current = optionEls.find(o => o.dataset.provider === selected);
      (current ?? testBtn).focus({ preventScroll: true });
    });
  };

  return {
    showChromeUnavailable,
    showMissingKey,
    clearCard,
    sheetOpen: () => sheetEl !== null,
  };
}
