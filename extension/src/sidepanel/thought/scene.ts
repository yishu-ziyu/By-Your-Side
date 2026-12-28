import { getQuickJS } from "quickjs-emscripten";
import type { Choice } from "../../shared/thought.js";

export type SceneEvent = {
  type: string;
  id?: string;
  value?: Choice;
  x?: number;
  y?: number;
  width: number;
  time?: number;
};
export type SceneOutput = {
  html: string;
  note: string;
  after?: number;
  values: Record<string, Choice>;
};

// WHY: 用户还在操作时，沿用已设置的倒计时。到点后不自动重复，除非这一轮再次请求。
export function nextWake(pending: number | undefined, requested: number | undefined, eventType: string) {
  if (requested !== undefined) return requested > 0 ? requested : undefined;
  return eventType === "timer" ? undefined : pending;
}

export function readScene(raw: string): SceneOutput {
  if (raw.length > 100000) throw Error("scene too large");
  const data = JSON.parse(raw);
  if (!data || typeof data.html !== "string" || !data.html.trim() || data.html.length > 65536) throw Error("empty scene");
  const values: Record<string, Choice> = Object.create(null);
  let room = 1600;
  if (data.values && typeof data.values === "object") {
    for (const [key, v] of Object.entries(data.values).slice(0, 32)) {
      if (!/^[a-zA-Z][\w-]{0,39}$/.test(key) || ["constructor", "prototype"].includes(key)) continue;
      if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 240)) {
        room -= key.length + String(v).length;
        if (room >= 0) values[key] = v;
      }
    }
  }
  const note = typeof data.note === "string" && data.note.length <= 220 ? data.note.trim() : "";
  const after =
    data.after === 0 ? 0 : Number.isFinite(data.after) && data.after > 0 ? Math.max(60, Math.min(60000, data.after)) : undefined;
  return { html: data.html, values, note, after };
}

// WHY: 模型只在有时间和内存上限的独立解释器中计算。解释器没有浏览器、扩展、文件或请求接口。
export async function sceneRuntime(program: string, prior: Record<string, Choice> = {}) {
  const engine = await getQuickJS();
  const vm = engine.newContext();
  vm.runtime.setMemoryLimit(12 * 1024 * 1024);
  vm.runtime.setMaxStackSize(256 * 1024);
  let until = 0;
  vm.runtime.setInterruptHandler(() => performance.now() > until);
  function run(script: string) {
    until = performance.now() + 65;
    const result = vm.evalCode(script, "scene.js");
    if (result.error) {
      result.error.dispose();
      throw Error("scene could not run");
    }
    try {
      if (vm.typeof(result.value) !== "string") throw Error("unexpected result");
      return vm.getString(result.value);
    } finally {
      result.value.dispose();
    }
  }
  try {
    const init = [
      "const __step = (()=>{",
      'const esc=x=>String(x??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/\\x27/g,"&#39;");',
      "const state=JSON.parse(" + JSON.stringify(JSON.stringify(prior)) + ");",
      "let delay,proposed;",
      "const wake=ms=>{delay=Number(ms)},keep=text=>{proposed=text};",
      "const draw=(()=>{",
      program,
      "return render;})();",
      'return event=>{delay=proposed=undefined; const v=draw(state,event); return JSON.stringify({html:typeof v==="string"?v:v?.html, note:proposed??v?.note,after:delay??v?.after,values:state});};',
      '})();"ready"',
    ].join("\n");
    run(init);
    return {
      update(event: SceneEvent) {
        const arg = JSON.stringify(event);
        if (arg.length > 12000) throw Error("event too large");
        return readScene(run("__step(" + arg + ")"));
      },
      dispose: () => vm.dispose(),
    };
  } catch (e) {
    vm.dispose();
    throw e;
  }
}
