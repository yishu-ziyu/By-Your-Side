import { aim, assertAim, bringIntoView, pageRect } from "../shared/aim.js";
import { chooseOptions, type OptionSpec } from "../shared/choose-options.js";
import { WRITE_PARTS, writeValue, type Written } from "../shared/write-value.js";
import { DEMONSTRATION_GUARDS } from "../../../shared/demonstrated-skill.js";
import { parseTarget, resolveArgs, resolveTargetSelector } from "../shared/target.js";
import { readFieldInPage } from "../shared/field-read-in-page.js";
import { FILL_UNDO_SUBMIT } from "../relay.js";
import { tell } from "./alive.js";

(function () {
  const ns = (window.__sideagent ??= {});

  if (ns.dom) return;
  ns.refs ??= new Map<number, Element>();

  function hasInvalidField(form: HTMLFormElement): boolean {
    return [...form.elements].some((el) => {
      if (el.getAttribute("aria-invalid") === "true") return true;
      const validity = (el as { validity?: { valid?: boolean } }).validity;

      return typeof validity?.valid === "boolean" && !validity.valid;
    });
  }

  // WHY: SPA forms routinely submit via event.preventDefault() + fetch/state (often with default method="get"), so defaultPrevented alone indicates an SPA submission; only suppress FILL_UNDO_SUBMIT when preventDefault() accompanies an invalid field (aria-invalid="true" or validity.valid === false), and mark unprevented GET submits as navigated:true so search navigations are forgotten rather than locked irreversible.
  function watchFormSubmit(
    form: HTMLFormElement,
    event: { readonly defaultPrevented: boolean },
    tokens: readonly string[],
    method: string,
    report: (tokens: readonly string[], navigated?: true) => void,
  ): void {
    const isGet = method === "get";
    let done = false;
    let timer: number | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }

      window.removeEventListener("pagehide", onUnload);
      window.removeEventListener("beforeunload", onUnload);
    };

    const finish = (shouldReport: boolean, navigated?: true) => {
      if (done) return;
      done = true;
      cleanup();

      if (shouldReport) report(tokens, navigated);
    };

    const onUnload = () => {
      finish(true, isGet && !event.defaultPrevented ? true : undefined);
    };

    window.addEventListener("pagehide", onUnload);
    window.addEventListener("beforeunload", onUnload);
    timer = window.setTimeout(() => {
      if (event.defaultPrevented && hasInvalidField(form)) {
        finish(false);

        return;
      }

      finish(true, isGet && !event.defaultPrevented ? true : undefined);
    }, 0);
  }

  document.addEventListener("submit", (event) => {
    const form = event.target;

    if (!event.isTrusted || !(form instanceof HTMLFormElement)) return;
    const tokens = [...form.elements].flatMap((el) => el.getAttribute("data-sideagent-undo") ?? []);

    if (!tokens.length) return;
    const report = (items: readonly string[], navigated?: true) => void tell({ type: FILL_UNDO_SUBMIT, tokens: items, ...(navigated ? { navigated } : {}) });
    const method = ((event as SubmitEvent).submitter?.getAttribute("formmethod")?.toLowerCase() || form.method || "").toLowerCase();

    watchFormSubmit(form, event, tokens, method, report);
  }, true);

  function mustResolve(target: string): Element {
    if (target.startsWith("@")) {
      const n = Number(target.slice(1));
      const el = Number.isInteger(n) ? ns.refs?.get(n) : undefined;

      if (!el || !el.isConnected) throw new Error(`ref ${target} 已失效，操作未执行。请重新 snapshot，在当前页面确认目标并使用新的 ref；不要继续重试旧 ref。`);

      return el;
    }

    const parsed = parseTarget(target);

    if (!parsed || parsed.kind === "ref") {
      throw new Error(`无效的 target: ${target}。操作未执行。请重新 snapshot，从当前结果选择 @ref、loc=css:、loc=role:、loc=href:、原生 CSS、xpath= 或 text=。`);
    }

    const args = resolveArgs(parsed);

    return resolveTargetSelector(args.kind, args.selector, DEMONSTRATION_GUARDS);
  }


  function atBottom(): boolean {
    const doc = document.documentElement;
    const total = Math.max(doc.scrollHeight, document.body?.scrollHeight ?? 0);

    return window.innerHeight + window.scrollY >= total - 2;
  }

  function assertViewportPoint(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error("坐标无效，操作未执行。");
    }

    const width = window.innerWidth;
    const height = window.innerHeight;

    if (x < 0 || y < 0 || x >= width || y >= height) {
      throw new Error("坐标不在当前视口内，操作未执行。");
    }
  }

  const fragmentKeys = new WeakMap<Element, string>();
  function checkFragmentKey(el: Element, key?: string | null): void {
    if (key && fragmentKeys.get(el) !== key) throw new Error("TARGET_GONE: 链接已替换，操作未执行。");
  }

  const MAX_DOM_LOCKS = 32;

  function createKeyedLockMap<V>() {
    const entries = new Map<string, V>();

    return {
      get: (key: string) => entries.get(key),
      set: (key: string, value: V) => {
        entries.delete(key);
        entries.set(key, value);

        while (entries.size > MAX_DOM_LOCKS) {
          const oldest = entries.keys().next().value;

          if (oldest === undefined) break;
          entries.delete(oldest);
        }
      },
      delete: (key: string) => {
        entries.delete(key);
      },
    };
  }

  const pointLocks = createKeyedLockMap<Element>();

  const nameLocks = createKeyedLockMap<Element>();

  const pointKey = (x: number, y: number) => `${x},${y}`;

  function namedTargetLabel(target: string): string | null {
    const parsed = parseTarget(target);

    if (parsed?.kind === "text") return parsed.sel;

    if (parsed?.kind === "role") return parsed.name;

    return null;
  }

  function mustResolveNamed(target: string, verb: string): Element {
    const label = namedTargetLabel(target);

    if (label === null) return mustResolve(target);
    let el: Element;

    try {
      el = mustResolve(target);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);

      if (/未找到元素/.test(message)) throw new Error(`TARGET_GONE: 目标文字「${label}」已不在页面上，没有${verb}`);
      throw err;
    }

    const locked = nameLocks.get(target);

    if (locked && locked !== el) {
      throw new Error(`TARGET_GONE: 目标文字「${label}」已换到别的元素上，没有${verb}`);
    }

    return el;
  }

  ns.dom = {
    readField: readFieldInPage,
    resolve(target: string): Element | null {
      try {
        return mustResolve(target);
      } catch {
        return null;
      }
    },

    rectOf(target: string): SideAgentRect {
      const el = mustResolve(target);
      if (namedTargetLabel(target) === null) nameLocks.delete(target);
      else nameLocks.set(target, el);
      bringIntoView(el);
      const r = pageRect(el);

      if (r.width === 0 && r.height === 0) throw new Error("元素不可见（零尺寸）");

      if (el.localName === "a" && el.ownerDocument === document && el.getClientRects().length > 1) {
        const key = fragmentKeys.get(el) ?? crypto.getRandomValues(new Uint32Array(4)).join("-");
        fragmentKeys.set(el, key);
        return { ...r, fragmentKey: key };
      }
      return r;
    },

    confirmForClick(target: string, fragmentKey?: string | null) {
      const el = mustResolveNamed(target, "点击");
      checkFragmentKey(el, fragmentKey);

      return aim(el, !!fragmentKey);
    },

    hitTestAt(target: string, x: number, y: number, fragmentKey?: string | null, href?: string | null): { hit: true } {
      const el = mustResolveNamed(target, "点击");

      if (!el.isConnected) {
        throw new Error(`ref ${target} 已失效，操作未执行。请重新 snapshot，在当前页面确认目标并使用新的 ref；不要继续重试旧 ref。`);
      }

      checkFragmentKey(el, fragmentKey);
      assertAim(el, x, y, href);
      nameLocks.delete(target);

      return { hit: true };
    },

    rememberPoint(x: number, y: number): { remembered: true; tag: string } {
      assertViewportPoint(x, y);
      const el = document.elementFromPoint(x, y);

      if (!el) {
        throw new Error("坐标处没有可命中的元素，操作未执行。无法确认该坐标操作。");
      }

      pointLocks.set(pointKey(x, y), el);

      return { remembered: true, tag: el.tagName };
    },

    confirmPoint(x: number, y: number): { same: true } {
      assertViewportPoint(x, y);
      const el = document.elementFromPoint(x, y);

      if (!el) {
        throw new Error("坐标处没有可命中的元素，操作未执行。无法确认该坐标操作。");
      }

      const locked = pointLocks.get(pointKey(x, y));

      if (!locked || locked !== el || !el.isConnected) {
        throw new Error("坐标处对象已替换，操作未执行。不要点击原坐标处的其他对象。");
      }

      return { same: true };
    },

    click(target: string): { clicked: true } {
      const el = mustResolve(target);
      bringIntoView(el);
      const r = el.getBoundingClientRect();

      const common = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: r.x + r.width / 2,
        clientY: r.y + r.height / 2,
      };

      el.dispatchEvent(new PointerEvent("pointerdown", { ...common, pointerType: "mouse" }));
      el.dispatchEvent(new MouseEvent("mousedown", common));
      el.dispatchEvent(new PointerEvent("pointerup", { ...common, pointerType: "mouse" }));
      el.dispatchEvent(new MouseEvent("mouseup", common));
      const html = el as HTMLElement;

      if (typeof html.click === "function") html.click();
      else el.dispatchEvent(new MouseEvent("click", common));

      return { clicked: true };
    },

    fill(target: string, value: string): Written {
      let el: HTMLElement;

      try {
        el = mustResolveNamed(target, "填写") as HTMLElement;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);

        if (message.startsWith("TARGET_GONE:")) return { refused: message };
        throw err;
      } finally {
        nameLocks.delete(target);
      }

      return writeValue(el, value, WRITE_PARTS);
    },

    selectOption(
      target: string,
      values: OptionSpec | OptionSpec[],
    ): ReturnType<typeof chooseOptions> {
      return chooseOptions(mustResolve(target) as HTMLSelectElement, values);
    },

    scrollBy(dy: number | null): { atBottom: boolean } {
      const delta = typeof dy === "number" && Number.isFinite(dy) ? dy : Math.round(window.innerHeight * 0.8);
      window.scrollBy(0, delta);

      return { atBottom: atBottom() };
    },

    async scrollToBottom(maxSteps = 20): Promise<{ atBottom: boolean }> {
      let steps = 0;

      while (!atBottom() && steps < maxSteps) {
        window.scrollBy(0, window.innerHeight);
        steps += 1;
        await new Promise((r) => setTimeout(r, 120));
      }

      return { atBottom: atBottom() };
    },
  };

  const nsWithEnvelope = ns as typeof ns & {
    domEnvelope?: (name: string, args: unknown[]) => unknown;
  };
  nsWithEnvelope.domEnvelope = (name: string, args: unknown[]) => {
    const table = ns.dom as unknown as Record<string, unknown> | undefined;
    const fn = table?.[name];
    if (typeof fn !== "function") return { ok: false, error: `domops 未注入 ${name}` };
    const toError = (error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) });
    try {
      const value = (fn as (...a: unknown[]) => unknown)(...args);
      return value instanceof Promise
        ? value.then(v => ({ ok: true as const, value: v }), toError)
        : { ok: true as const, value };
    } catch (error) {
      return toError(error);
    }
  };
})();
