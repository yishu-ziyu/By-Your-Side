import {isolatedReadContext} from '../isolated-read-context.js';
import {withObservedDocumentIdentity, recordObservedDocument, assertSameDocument} from "../observation-document.js";
import {elementMatches, unsupportedPropertiesNote, validateElementRead, type ElementProperty, type ElementValue} from "../../../../shared/element-state.js";
import { restrictMemoCheck } from "./memo-check.js";
import { LEAD_SESSION_ID, type ToolContract } from "../../../../shared/protocol.js";
import { axBackendNodeFor, isAxRef, snapshotRefKind } from "../axstate.js";
import { parseTarget as sharedParseTarget, resolveArgs, resolveTargetSelector } from "../../shared/target.js";
import { sendCommand } from "../debugger.js";
import { assertNoPendingDialog } from "../page-events.js";
import { getWorkingTabId, resolveReadableTab, resolveTabForRead } from "../state.js";
import type { CopiedFieldProof } from '../../../../shared/copied-field.js';
import { DEMONSTRATION_GUARDS } from "../../../../shared/demonstrated-skill.js";
import { SENSITIVE_FIELD_NAME } from "../../../../shared/trace-sanitize.js";
import { readFieldInPage } from "../../shared/field-read-in-page.js";
import { ensureDomOps, notExecuted } from "./page-call.js";

const MAX_ELEMENT_CHARS = 1_000_000;

type ReadElementResult = ToolContract["read_element"]["data"];

type ElementData = Omit<ReadElementResult, 'tabId' | 'target' | 'check' | 'documentId'> & { textContent: string; editable?: true; secret?: true; layoutText?: string; unrendered?: true; early?: true };

type InternalReadResult = ReadElementResult & ElementData;

type ReadReply = { ok: true; data: ElementData } | { ok: false; error: string };

interface ElementRead { data: ElementData; documentId?: string }

function typedReadElementError(error: unknown): Error {
  const text = error instanceof Error ? error.message : String(error);

  if (/^(NOT_FOUND|NOT_READY|AMBIGUOUS|PERMISSION_DENIED|IDENTITY_CHANGED|INVALID_ARGUMENT|TRANSPORT_ERROR|CANCELLED|CAPTURE_INCOMPLETE):/.test(text)) {
    return error instanceof Error ? error : new Error(text);
  }

  if (/匹配 \d+ 个/.test(text)) return new Error(`AMBIGUOUS: ${text}`);

  if (/未找到/.test(text)) return new Error(`NOT_FOUND: ${text}`);

  if (/条件未满足/.test(text)) return new Error(`NOT_READY: ${text}`);

  if (/无效的|不能为空|不支持的|READBACK_INVALID/.test(text)) return new Error(`INVALID_ARGUMENT: ${text}`);

  if (/已失效|已过期|不属于当前|DOCUMENT_CHANGED|STALE_DOCUMENT|READBACK_DOCUMENT|目标已失效/.test(text)) return new Error(`IDENTITY_CHANGED: ${text}`);

  if (/权限|DevTools|占用|PERMISSION|没有工作标签页/.test(text)) return new Error(`PERMISSION_DENIED: ${text}`);

  if (/disconnected|Extension|ECONN|transport/i.test(text)) return new Error(`TRANSPORT_ERROR: ${text}`);

  return error instanceof Error ? error : new Error(text);
}

export function readInPage(kind: "ref" | "css", ref: number | null, selector: string | null, properties: ElementProperty[], supplied: Element | null, readback: {deadline:number;originalNode?:boolean} | null, sensitiveName: string, layout = false, readField?: typeof readFieldInPage): ReadReply {
  try {
    if(readback&&Date.now()>=readback.deadline)throw new Error('READBACK_TIMEOUT');

    if(readback && !supplied?.isConnected)throw new Error('READBACK_NODE_DETACHED');
    let element: Element | null | undefined = supplied;

    if (!element && kind === 'ref') {
      element = window.__sideagent?.refs?.get(ref ?? -1);

      if (!element || !element.isConnected) throw new Error(`ref @${ref} 已过期；请重新 snapshot`);
    } else if (!element) {
      let matches: NodeListOf<Element>;

      try { matches = document.querySelectorAll(selector ?? ''); }
      catch { throw new Error(`无效的 CSS 选择器: ${selector}`); }

      if (!matches.length) throw new Error(`未找到目标元素: ${selector}`);

      if (matches.length > 1) throw new Error(`CSS 选择器匹配 ${matches.length} 个元素: ${selector}`);
      element = matches[0];
    }

    if (!element?.isConnected) throw new Error('目标已失效；请重新 snapshot');
    const el = element as unknown as HTMLElement & HTMLInputElement & HTMLMediaElement & HTMLOptionElement;
    const tagName = element.nodeType === 3 ? '#text' : String(element.tagName || '').toLowerCase();
    const hasValue = ['input', 'textarea', 'select', 'option'].includes(tagName);

    const secretField = element.nodeType === 1 && !!(readField ?? window.__sideagent!.dom!.readField).call(element, null, 0, sensitiveName)?.sensitive;

    if (readback && secretField) throw new Error('READBACK_PROTECTED');

    const maskValue = (raw: string): string => (secretField ? (raw ? `<${raw.length} chars>` : '') : raw);
    const textContent = maskValue(String(element.textContent ?? ''));

    if (readback) {
      if (!hasValue && (!readback.originalNode || !el.isContentEditable)) throw new Error('READBACK_UNSUPPORTED_FIELD');
      const value = hasValue ? String(el.value ?? '') : String(el.innerText);
      return { ok: true, data: { tagName, textContent: '', value, properties: { value } } };
    }

    const values: Partial<Record<ElementProperty, ElementValue | null>> = {};
    const unavailable: ElementProperty[] = [];
    const renderedText = (): string => {
      const excludedTags = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);
      const renderedPath = new Map<Element, boolean>();

      const isAllowedByDetails = (node: Node): boolean => {
        for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
          if (ancestor.tagName !== 'DETAILS' || (ancestor as HTMLDetailsElement).open) continue;

          const summary = Array.from(ancestor.children).find(child => child.tagName === 'SUMMARY');
          if (!summary?.contains(node)) return false;
        }

        return true;
      };

      const isVisible = (element: Element): boolean => {
        const cached = renderedPath.get(element);
        if (cached === false) return false;
        const path: Element[] = [];

        for (let current: Element | null = element; current; current = current.parentElement) {
          const known = renderedPath.get(current);
          if (known === false) {
            for (const item of path) renderedPath.set(item, false);
            return false;
          }
          if (known === true) break;

          const style = getComputedStyle(current);
          const opacity = Number.parseFloat(style.opacity);
          const hidden = excludedTags.has(current.tagName) || style.display === 'none'
            || style.getPropertyValue('content-visibility') === 'hidden' || opacity === 0;

          path.push(current);
          if (hidden) {
            for (const item of path) renderedPath.set(item, false);
            return false;
          }
        }

        for (const item of path) renderedPath.set(item, true);
        const visibility = getComputedStyle(element).visibility;
        return visibility !== 'hidden' && visibility !== 'collapse';
      };

      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let text = '';

      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.parentElement && isAllowedByDetails(node) && isVisible(node.parentElement)) text += node.textContent ?? '';
      }

      return text;
    };

    const readValueProperty = (display: boolean): string | undefined => {
      if (hasValue) {
        if (!display) return maskValue(String(el.value ?? ''));
        const select = tagName === 'select' ? el as unknown as HTMLSelectElement : null;
        const option = tagName === 'option' ? el as unknown as HTMLOptionElement : null;
        const shown = option ? option.textContent : select ? (select.selectedOptions?.[0]?.textContent ?? select.options?.[select.selectedIndex]?.textContent ?? select.value) : el.value;
        return maskValue(String(shown ?? ''));
      }
      if (element.nodeType === 3) return undefined;
      const ariaVal = display
        ? (el.getAttribute?.('aria-valuetext') ?? el.getAttribute?.('aria-valuenow'))
        : (el.getAttribute?.('aria-valuenow') ?? el.getAttribute?.('aria-valuetext'));
      return ariaVal === null || ariaVal === undefined ? undefined : maskValue(ariaVal);
    };

    for (const property of properties) {
      let value: ElementValue | undefined;

      if (property === 'textContent') value = textContent;
      else if (property === 'visibleText') value = renderedText();
      else if (property === 'value' || property === 'displayValue') value = readValueProperty(property === 'displayValue');
      else if (property === 'visible' && element.nodeType !== 3) {
        const style = getComputedStyle(element);
        value = element.getClientRects().length > 0 && Element.prototype.checkVisibility?.call(element,{opacityProperty:true}) !== false && style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.display !== 'none';
      } else if (property === 'enabled' && element.nodeType !== 3) value = !el.matches(':disabled') && el.getAttribute('aria-disabled') !== 'true';
      else if (property === 'checked' && tagName === 'input' && ['checkbox', 'radio'].includes(el.type)) value = el.checked;
      else if (property === 'selected' && tagName === 'option') value = el.selected;
      else if (['checked', 'selected', 'expanded', 'pressed'].includes(property) && element.nodeType !== 3) {
        const aria = el.getAttribute?.('aria-' + property);

        if (aria === 'true' || aria === 'false') value = aria === 'true';
        else if (aria === 'mixed') value = aria;
      } else if (['paused', 'ended', 'currentTime', 'duration'].includes(property) && ['audio', 'video'].includes(tagName)) value = el[property as 'paused' | 'ended' | 'currentTime' | 'duration'];

      if (value === undefined || (typeof value === 'number' && !Number.isFinite(value))) {
        values[property] = null;
        unavailable.push(property);
      } else values[property] = value;
    }

    let anchorSource: ElementData['anchorSource'];
    let fullText: string | undefined;
    let inputRange: ElementData['inputRange'];

    if (element.nodeType !== 3 && typeof el.getAttribute === 'function') {
      const shown = textContent.replace(/\s+/g, ' ').trim();
      const tail = /(?:…|\.{3})$/;
      const prefix = shown.replace(tail, '').trimEnd().toLowerCase();

      if (tail.test(shown) && prefix.length >= 3) {
        fullText = [el.getAttribute('title'), el.getAttribute('aria-label'), el.getAttribute('aria-description')]
          .map(raw => (raw ?? '').replace(/\s+/g, ' ').trim())
          .find(full => full.length > prefix.length && full.toLowerCase().startsWith(prefix) && full !== shown);
      }

      if (tagName === 'input' && ['time', 'date', 'datetime-local', 'month', 'week', 'number', 'range'].includes(el.type)) {
        const range: NonNullable<ElementData['inputRange']> = { type: el.type };

        for (const key of ['min', 'max', 'step'] as const) {
          const limit = el.getAttribute(key);

          if (limit) range[key] = limit;
        }

        if (el.validity.rangeUnderflow) range.problem = 'rangeUnderflow';
        else if (el.validity.rangeOverflow) range.problem = 'rangeOverflow';
        else if (el.validity.stepMismatch) range.problem = 'stepMismatch';
        inputRange = range;
      }

      const clip = (value: string | null | undefined) => value == null ? null : value.slice(0, 180);
      const by = el.getAttribute('aria-labelledby');
      const label = el.labels?.[0]?.textContent || (by ? by.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ') : null);
      const image = el.querySelector?.('img[alt], svg[aria-label]');
      let ancestor: string | null = null;

      if (!textContent.trim()) {
        let parent = el.parentElement;

        for (let depth = 0; parent && depth < 4; depth++, parent = parent.parentElement) {
          if (parent.textContent?.trim()) { ancestor = parent.textContent; break; }
        }
      }

      anchorSource = { tag: tagName, role: el.getAttribute('role'), type: el.getAttribute('type'), name: clip(el.getAttribute('name')),
        ariaLabel: clip(el.getAttribute('aria-label')), label: clip(label), placeholder: clip(el.getAttribute('placeholder')),
        title: clip(el.getAttribute('title')), alt: clip(image?.getAttribute('alt') ?? image?.getAttribute('aria-label')),
        text: hasValue ? null : clip(textContent), ancestorText: clip(ancestor), autocomplete: el.getAttribute('autocomplete') };
    }

    const scopeLabels:string[]=[];
    let scope=element.parentElement;

    for(let depth=0;scope&&depth<8&&scopeLabels.length<4;depth++,scope=scope.parentElement){
      const role=scope.getAttribute?.('role')||scope.tagName?.toLowerCase();

      if(!['form','dialog','region','group','row','article','section','fieldset'].includes(role))continue;
      const labelledBy=scope.getAttribute?.('aria-labelledby');

      const name=scope.getAttribute?.('aria-label')
        ||(labelledBy?labelledBy.split(/\s+/).map(id=>document.getElementById(id)?.textContent??'').join(' '):'')
        ||scope.querySelector?.(':scope > legend, :scope > h1, :scope > h2, :scope > h3')?.textContent;

      if(name?.trim())scopeLabels.push(`${role}: ${name.trim().slice(0,180)}`);
    }

    const data: ElementData = {tagName,textContent,url:element.ownerDocument?.location.href ?? location.href};

    if(fullText!==undefined)data.fullText=fullText;

    if(inputRange)data.inputRange=inputRange;

    if(el.isContentEditable)data.editable=true;

    if(scopeLabels.length)data.scopeLabels=scopeLabels;

    if(hasValue)data.value=maskValue(String(el.value ?? ''));

    if(secretField)data.secret=true;

    const visibleLayout = (box: Element | null) => {
      const visibleBox = (node: Element) => node.getClientRects().length > 0
        && Element.prototype.checkVisibility?.call(node, {visibilityProperty:true, opacityProperty:true}) !== false;
      let rendered = !!box && visibleBox(box);
      if (box && !rendered && getComputedStyle(box).display === 'contents') {
        for (const child of box.querySelectorAll('*')) {
          if (visibleBox(child)) { rendered = true; break; }
        }
        const showsContents = (node: Element) => {
          if (getComputedStyle(node).visibility !== 'visible') return false;
          let parent = node.parentElement;
          while (parent && getComputedStyle(parent).display === "contents") parent = parent.parentElement;
          return !parent || Element.prototype.checkVisibility?.call(parent, {visibilityProperty:true,opacityProperty:true}) !== false;
        };
        if (!rendered && showsContents(box)) {
          const range = box.ownerDocument.createRange();
          for (const child of box.childNodes) {
            if (child.nodeType !== Node.TEXT_NODE) continue;
            range.selectNode(child);
            if (range.getClientRects().length) { rendered = true; break; }
          }
        }
      }

      return rendered;
    };
    if(layout || properties.length === 0){
      if(visibleLayout(element.nodeType===3 ? element.parentElement : el)){
        data.layoutText=element.nodeType===3?textContent:maskValue(String(el.innerText??textContent));
        const docBody=el.ownerDocument?.body;
        const docTextLen=docBody?String(docBody.innerText??docBody.textContent??'').trim().length:0;
        const elTextLen=data.layoutText.trim().length;
        if(el===docBody||el===el.ownerDocument?.documentElement||(docTextLen>0&&elTextLen>=docTextLen*0.85))data.coversDocument=true;
      }
      else data.unrendered=true;
    }

    if(properties.length)data.properties=values;

    if(unavailable.length)data.note=`该元素不支持或尚无有效的 ${unavailable.join('、')} 属性，已返回 null；请观察实际目标状态。`;

    if(anchorSource)data.anchorSource=anchorSource;
    const stableElement = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;
    if (stableElement instanceof Element) {
      const stable = stableElement.id ? [`#${CSS.escape(stableElement.id)}`] : ['data-testid','data-test-id','aria-label','name'].flatMap(name => {
        const value = stableElement.getAttribute(name);
        return value ? [`${stableElement.tagName.toLowerCase()}[${name}="${CSS.escape(value)}"]`] : [];
      });
      for (const selector of stable) {
        if (document.querySelectorAll(selector).length === 1 && document.querySelector(selector) === stableElement) { data.persistentTarget = `loc=css:${selector}`; break; }
      }
    }

    return {ok:true,data};
  } catch (error) { return {ok:false,error:error instanceof Error ? error.message : String(error)}; }
}

function parseTarget(target: string): {
  kind: "ref" | "css" | "xpath" | "text" | "role" | "href" | "demonstration";
  ref?: number;
  selector?: string;
  normalized: string;
} {
  const parsed = sharedParseTarget(target);

  if (!parsed) throw new Error(`无效的 target: ${target}；支持 @ref / loc=css: / loc=role: / loc=href: / xpath= / text= / 原生 CSS`);

  if (parsed.kind === "css" && target.trim().startsWith("loc=")) throw new Error("INVALID_ARGUMENT: read_element 只支持当前 @ref、loc=css:、loc=role:、loc=href:、xpath=、text= 或原生 CSS；未知 loc= 格式未执行。");

  if (parsed.kind === "ref") return { kind: "ref", ref: parsed.n, normalized: target };
  const args = resolveArgs(parsed);

  return { kind: args.kind as "css" | "xpath" | "text" | "role" | "href" | "demonstration", selector: args.selector, normalized: args.kind === "css" ? `loc=css:${args.selector}` : target };
}

async function readObject(tabId: number, objectId: string, properties: ElementProperty[], check: () => void, layout: boolean, readback?: { deadline: number; originalNode?: boolean }): Promise<ElementData> {
  const { result, exceptionDetails } = await sendCommand<{ result?: { value?: ReadReply }; exceptionDetails?: { exception?: { description?: string }; text?: string } }>(tabId, "Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: `function() { return (${readInPage.toString()})("css", null, null, ${JSON.stringify(properties)}, this, ${JSON.stringify(readback ?? null)}, ${JSON.stringify(SENSITIVE_FIELD_NAME.source)}, ${layout}, ${readFieldInPage.toString()}); }`,
    returnByValue: true,
  });

  check();

  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text ?? "读取目标失败");

  return dataOf(result?.value);
}

async function readResolvedNode(
  tabId: number,
  target: { kind: "xpath" | "text" | "role" | "href" | "css" | "demonstration"; selector: string },
  properties: ElementProperty[],
  check: () => void,
  layout = false,
  captureIdentity = false,
  any = false,
): Promise<ElementData> {
  check();
  const contextId = await isolatedReadContext(tabId);
  check();
  const expression = `(${resolveTargetSelector.toString()})(${JSON.stringify(target.kind)}, ${JSON.stringify(target.selector)}, ${JSON.stringify(DEMONSTRATION_GUARDS)}, ${any === true})`;

  const evaluated = await sendCommand<{ result?: { objectId?: string }; exceptionDetails?: { exception?: { description?: string }; text?: string } }>(
    tabId,
    "Runtime.evaluate",
    { expression, returnByValue: false,contextId },
  );

  if (evaluated.exceptionDetails) throw new Error(evaluated.exceptionDetails.exception?.description ?? evaluated.exceptionDetails.text ?? "目标解析失败");
  const objectId = evaluated.result?.objectId;

  if (!objectId) throw new Error("目标不是元素");

  try {
    check();

    const data = await readObject(tabId, objectId, properties, check, layout);
    if (captureIdentity) {
      const described = await sendCommand<{ node: { backendNodeId: number } }>(tabId, 'DOM.describeNode', { objectId });
      data.nodeIdentity = { kind: 'ax', backendNodeId: described.node.backendNodeId };
    }
    return data;
  } finally {
    await sendCommand(tabId, "Runtime.releaseObject", { objectId }).catch(() => {  });
  }
}

function dataOf(reply: ReadReply | undefined): ElementData {
  if (!reply || typeof reply.ok !== "boolean") throw new Error("页面读取未返回结构化结果");

  if (!reply.ok) throw new Error(reply.error);
  const { data } = reply;

  if (data.textContent.length > MAX_ELEMENT_CHARS) throw new Error(`元素文本超过安全上限 ${MAX_ELEMENT_CHARS} 字符，未返回部分内容`);

  if (data.layoutText !== undefined && (typeof data.layoutText !== 'string' || data.layoutText.length > MAX_ELEMENT_CHARS)) throw new Error('元素未返回完整且有界的布局文字');

  if (data.value !== undefined && data.value.length > MAX_ELEMENT_CHARS) throw new Error(`字段值超过安全上限 ${MAX_ELEMENT_CHARS} 字符，未返回部分内容`);

  return data;
}

async function readAxRef(tabId: number, ref: number, properties: ElementProperty[], readback?: {documentId:string;deadline:number;originalNode?:boolean}, check=()=>{}, layout = false): Promise<ElementData> {
  check();
  const backendNodeId=readback?.originalNode ? ref : axBackendNodeFor(tabId,ref)??ref;
  const executionContextId=await isolatedReadContext(tabId);
  check();
  const resolved = await sendCommand<{ object?: { objectId?: string } }>(tabId, "DOM.resolveNode", { backendNodeId,executionContextId });
  const objectId = resolved.object?.objectId;

  if (!objectId) throw new Error(readback?'READBACK_NODE_UNRESOLVED':`ref @${ref} 已过期；请重新 snapshot`);

  try {
    check();

    if(readback) { await assertSameDocument(tabId,readback.documentId); check(); }

    return {...await readObject(tabId, objectId, properties, check, layout, readback),nodeIdentity:{kind:'ax',backendNodeId}};
  } finally { await sendCommand(tabId, 'Runtime.releaseObject', {objectId}).catch(() => {}); }
}

const LOADING_PATIENCE_MS = 3_000;

const readNow = (injection: chrome.scripting.ScriptInjection<Parameters<typeof readInPage>, ReadReply>) => chrome.scripting.executeScript({ ...injection, injectImmediately: true });

// WHY: a page still loading may show stand-in text, so it gets a moment to finish; one whose script never answers must still be readable.
async function readOnceLoaded(injection: chrome.scripting.ScriptInjection<Parameters<typeof readInPage>, ReadReply>): ReturnType<typeof readNow> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>(resolve => { timer = setTimeout(resolve, LOADING_PATIENCE_MS); }).then(() => readNow(injection));
  try {
    return await Promise.race([chrome.scripting.executeScript(injection), late.then(results => results.map(item => item.result?.ok ? { ...item, result: { ...item.result, data: { ...item.result.data, early: true as const } } } : item))]);
  }
  finally { clearTimeout(timer); }
}

async function readDom(tabId: number, target: ReturnType<typeof parseTarget>, member: string, properties: ElementProperty[], readback?: {documentId:string;deadline:number;originalNode?:boolean}, check=()=>{}, layout = false): Promise<ElementRead> {
  check();

  const args: Parameters<typeof readInPage> = [target.kind === "ref" ? "ref" : "css", target.kind === "ref" ? (target.ref ?? null) : null, target.kind === "css" ? (target.selector ?? null) : null, properties, null, readback??null, SENSITIVE_FIELD_NAME.source, layout];

  const injection: chrome.scripting.ScriptInjection<Parameters<typeof readInPage>, ReadReply> = {
    target: readback ? { tabId, documentIds: [readback.documentId] } : { tabId },
    world: "ISOLATED",
    func: readInPage,
    args,
  };

  await ensureDomOps(tabId);

  const results = await (readback ? readNow(injection) : readOnceLoaded(injection));

  check();
  const first = results[0] as (chrome.scripting.InjectionResult<ReadReply> & { error?: unknown }) | undefined;

  if (!first) throw new Error("页面读取没有返回结果");

  const data = dataOf(first.result);

  if(readback&&first.documentId!==readback.documentId)throw new Error('READBACK_DOCUMENT_CHANGED');

  if (first.documentId) recordObservedDocument(tabId, member, first.documentId);

  const result: ElementRead = {data};

  if (first.documentId) result.documentId=first.documentId;

  return result;
}

export async function readElement(
  params: ToolContract["read_element"]["params"],
  executionKey: string = LEAD_SESSION_ID,
  checkCurrent:()=>void=()=>{},
): Promise<ReadElementResult> {
  try {
    const result = await readElementInner(params, executionKey, checkCurrent);
    const { secret: _secret, layoutText, unrendered: _unrendered, early, editable: _editable, textContent: _rawText, ...data } = result;
    const note = [data.note, _unrendered && "元素当前未显示，未返回显示文字；需要原始 DOM 文字时请用 properties:['textContent']。", early && "网页还没加载完，这里的内容可能还会变。"].filter(Boolean).join(' ');

    return { ...data, ...(layoutText !== undefined ? { text: layoutText, truncated: false as const } : {}), ...(note ? { note } : {}) };

  } catch (error) {
    throw typedReadElementError(error);
  }
}

export async function copyTargetIdentity(params: { tabId?: number; target: string }, executionKey: string, allowSelect = false): Promise<Omit<CopiedFieldProof, 'sha256' | 'chars'> | null> {
  const data = await readElementInner(params, executionKey, undefined, false, true);
  if (data.secret || !data.documentId || !data.nodeIdentity || !['input', 'textarea'].includes(data.tagName) && !data.editable && !(allowSelect && data.tagName === 'select')) return null;
  return { tabId: data.tabId, documentId: data.documentId, backendNodeId: data.nodeIdentity.backendNodeId };
}

export async function readFillSource(source: {tabId?: number; target: string}, executionKey: string = LEAD_SESSION_ID): Promise<{ text: string; early?: true }> {
  let data: ElementData & {tabId: number};

  try {
    data = await readElementInner({tabId: source.tabId, target: source.target, properties: ['displayValue']}, executionKey, undefined, true);
  } catch (error) {
    throw typedReadElementError(error);
  }

  if (data.secret) throw new Error('PERMISSION_DENIED: from 指向密码、验证码或卡号这类敏感栏，不读取它的内容；填写未执行。');

  if (data.unrendered) throw new Error('NOT_READY: 来源元素不可见（没有显示在页面上，或在收起的区域里），不读取它的文字；填写未执行。');
  const raw = ['input', 'textarea', 'select'].includes(data.tagName) ? data.properties?.displayValue
    : data.layoutText;

  if (typeof raw !== 'string') throw new Error('NOT_READY: from 指向的元素读不出文字；填写未执行。');
  const text = raw.trim();

  if (!text) throw new Error('NOT_READY: from 指向的元素没有可见文字；填写未执行。请确认 from 指的是那段文字所在的元素。');

  return data.early ? { text, early: true } : { text };
}

async function readElementInner(
  params: ToolContract["read_element"]["params"],
  executionKey: string = LEAD_SESSION_ID,
  checkCurrent:()=>void=()=>{},
  fillSource = false,
  captureIdentity = false,
): Promise<InternalReadResult> {
  const readback = params.copyRead ? { ...params.copyRead, originalNode: true } : params.readback ? { ...params.readback, originalNode: false } : undefined;

  const check=()=>{
    if(!readback)return;
    checkCurrent();

    if(!readback.documentId||!Number.isFinite(readback.deadline)||params.expect)throw new Error('READBACK_INVALID_CONSTRAINT');

    if(Date.now()>=readback.deadline)throw new Error('READBACK_TIMEOUT');
  };

  check();
  if (params.any !== undefined && typeof params.any !== "boolean") throw new Error("INVALID_ARGUMENT: any 必须是布尔值。");
  const {properties, unsupported} = validateElementRead(params);

  const withNote = <T extends ReadElementResult>(result: T): T => {
    if (!unsupported.length) return result;

    return {...result, note: [unsupportedPropertiesNote(unsupported), result.note].filter(Boolean).join(' ')};
  };
  const tabId = params.tabId ?? await getWorkingTabId(executionKey);
  check();

  if (tabId == null) throw new Error("当前执行成员没有工作标签页；请提供需要读取的 tabId");
  const tab = await (fillSource ? resolveTabForRead : resolveReadableTab)(tabId, executionKey);
  check();

  if (tab.id == null) throw new Error(`标签页 ${tabId} 已关闭`);
  assertNoPendingDialog(tabId);
  if (restrictMemoCheck(tab.url, params.reviewMemoRows, params.reviewOtherTitle, tab.id, params.reviewMemoTitle, params.reviewMemoTextRows)) throw new Error("当前只核对标题或指定范围的笔记，不能额外读取页面元素。");
  const target = parseTarget(params.target);

  const checkDocument=async()=>{
    check();

    if(readback) {
      try { await assertSameDocument(tabId,readback.documentId); }
      catch { throw new Error('READBACK_DOCUMENT_CHANGED'); }

      check();
    }
  };

  await checkDocument();

  if(readback && (readback.nodeIdentity?.kind!=='ax' || target.kind!=='ref'
    || !Number.isSafeInteger(readback.nodeIdentity.backendNodeId) || target.ref===undefined
    || (readback.originalNode ? readback.nodeIdentity.backendNodeId!==target.ref : !isAxRef(tabId,target.ref) || readback.nodeIdentity.backendNodeId!==axBackendNodeFor(tabId,target.ref))))throw new Error('READBACK_NODE_IDENTITY_UNVERIFIABLE');

  const read = async (): Promise<{data:ElementData;documentId?:string}> => {
    check();

    if (target.kind !== 'ref') {
      const kind = target.kind;
      const selector = target.selector ?? "";
      const observed = await withObservedDocumentIdentity(tabId, executionKey, () => readResolvedNode(tabId, { kind, selector }, properties, check, fillSource, captureIdentity, params.any), check);

      const read: ElementRead = {data:observed.value};

      if(observed.documentId)read.documentId=observed.documentId;

      return read;
    }

    if (target.kind === 'ref') {
      const ref = target.ref!;

      if (readback || isAxRef(tabId, ref)) {
        const observed=await withObservedDocumentIdentity(tabId,executionKey,()=>readAxRef(tabId,ref,properties,readback,check,fillSource),check);
        check();

        const read: ElementRead = {data:observed.value};

        if(observed.documentId)read.documentId=observed.documentId;

        return read;
      }

      if (snapshotRefKind(tabId) !== 'dom') throw new Error(`ref @${ref} 已过期或不属于当前 snapshot；请重新 snapshot 或使用唯一 CSS`);
    }

    return readDom(tabId, target, executionKey, properties,readback,check,fillSource);
  };

  if (!params.expect) {
    const observed = await read().catch(error=>{
      if(readback&&error?.code==='STALE_DOCUMENT')throw new Error('READBACK_DOCUMENT_CHANGED');
      throw error;
    });

    await checkDocument();

    const result: InternalReadResult = {tabId,target:target.normalized,...observed.data};

    if(observed.documentId)result.documentId=observed.documentId;

    return withNote(result);
  }

  const expected = params.expect;
  const started = Date.now();
  let finalDocumentId:string|undefined;

  const observed = await withObservedDocumentIdentity(tabId, executionKey, async () => {
    while (true) {
      const current = await read();
      const data=current.data;
      finalDocumentId=current.documentId;
      const actual = data.properties?.[expected.property];

      if (actual === undefined) throw new Error(`页面未返回 ${expected.property} 属性，未验证成功。`);

      if (actual === null) throw new Error(`该元素不支持或尚无有效的 ${expected.property} 属性；请观察实际目标状态。`);

      if (elementMatches(actual, expected)) return {tabId,target:target.normalized,...data,check:{matched:true as const,property:expected.property,elapsedMs:Date.now()-started}};
      const remaining = (params.timeoutMs ?? 0) - (Date.now() - started);

      if (remaining <= 0 && 'notEquals' in expected) throw notExecuted(new Error('NOT_READY: 在等待时间内没有观察到可见结果更新。'));
      if (remaining <= 0) throw notExecuted(new Error(`NOT_READY: 条件未满足：${target.normalized} 的 ${expected.property} 当前为 ${JSON.stringify(actual).slice(0,200)}，期望 ${JSON.stringify(expected).slice(0,250)}；页面未被修改，未验证成功。`));
      await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
    }
  });

  const documentId=observed.documentId??finalDocumentId;

  const result: InternalReadResult = {...observed.value};

  if(documentId)result.documentId=documentId;

  return withNote(result);
}
