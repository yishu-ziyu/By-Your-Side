import type { ResolvedTranslationTarget, TranslationCommand, TranslationReceipt, TranslationMode, TranslationFont, TranslationPageResult, TranslationTargetHop } from '../../../shared/page-translation.js';
import type { TranslationRecord } from './original-words.js';

export function translationInPage(
  command: TranslationCommand,
  guardedLabel: string,
  resolvedTargets?: ResolvedTranslationTarget[],
): TranslationPageResult {
  let mutated = false;
  let applied = 0;

  try {
  type Segment = {id: string; node: Text; original: string; translation?: string};

  type Override = {element: HTMLElement; property: string; value: string; priority: string; hadStyle: boolean; applied: string};

  type Block = {pendingMark?: HTMLElement; id: string; element: HTMLElement; segments: Segment[]; output?: HTMLElement; overrides?: Override[]; unplaced?: boolean; rank?: number; nearViewport?: boolean};

  type Scope = {
    url: string;
    targets: Map<HTMLElement, Array<{ node: Text; original: string }>>;
    roots?: Set<Element>;
    skipped?: number;
  };

  type State = {
    scope?: Scope;
    token: string; url: string; language: string; mode: TranslationMode; fontSize: number | null; fontFamily: TranslationFont; color: string;
    next: number; blocks: Map<HTMLElement, Block>; ownerOf: WeakMap<Text, Block>; reverted: Map<HTMLElement, number>; observer: MutationObserver;
    restore: () => void; markTimer?: ReturnType<typeof setTimeout>;
    pageChanged: () => void; dirty: boolean; scannedAt: number; scanCost: number; skipped: number; controls: number;
    rankedAtScrollY: number; rankedAtHeight: number;
  };

  const looks = (owner?: {mode?: TranslationMode; fontSize?: number | null; fontFamily?: TranslationFont; color?: string}) => ({mode: owner?.mode ?? 'bilingual' as const, fontSize: owner?.fontSize ?? null, fontFamily: owner?.fontFamily ?? 'original' as const, color: owner?.color ?? 'original'});

  const lookKeys = ['mode', 'fontSize', 'fontFamily', 'color'] as const;
  const looksDifferent = (owner: State) => lookKeys.some(key => command[key] !== undefined && command[key] !== owner[key]);

  if (command.color && command.color !== 'original' && !CSS.supports('color', command.color)) throw new Error('浏览器不认识这个译文颜色，请换成颜色英文名或 #7c3aed 这样的色号');

  const documentUrl = () => { const url = new URL(location.href); url.hash = '';

 return url.href; };

  const newToken = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(36)).join('-');

  const world = globalThis as typeof globalThis & {__bysTranslationState?: State};
  let state = world.__bysTranslationState;
  const record = globalThis.__bysTranslation as TranslationRecord;

  const segmentForNode = (element: HTMLElement, node: Text, index: number): Segment | undefined => {
    const direct = state?.blocks.get(element)?.segments[index];
    if (direct?.node === node) return direct;
    const owner = state?.ownerOf.get(node);
    if (owner && state?.blocks.get(owner.element) === owner) {
      const owned = record.segmentOf.get(node) as Segment | undefined;
      if (owned?.node === node) return owned;
    }
    return undefined;
  };

  const original = (element: HTMLElement, node: Text, index: number) => {
    const segment = segmentForNode(element, node, index);
    return segment && node.data === (state?.mode === 'translated' ? segment.translation ?? segment.original : segment.original) ? segment.original : node.data;
  };

  const excluded = 'script,style,noscript,textarea,input,select,pre,code,svg,canvas,iframe,[contenteditable]:not([contenteditable="false"]),[translate="no"],.notranslate,[data-bys-translation],[hidden],[aria-hidden="true"],[id^="__sideagent"],[id^="sideagent-"]';

  const guarded = new RegExp(guardedLabel, 'i');
  const keptButtons = new Set<Element>();
  const buttonKinds = new Map<Element, boolean>();
  const buttonInfo = new Map<Element, { acts: boolean; strong: boolean }>();
  type ButtonGroup = { buttons: HTMLButtonElement[]; wrappers?: Element[]; inList: boolean; stats?: { strongCount: number; guardedCount: number; hasTwoTimed: boolean } };
  const containerGroups = new Map<Element, Map<string, ButtonGroup | null>>();
  const directGroups = new Map<Element, ButtonGroup | null>();
  const excludedCache = new Map<Element, boolean>();
  type ParentParagraph = HTMLElement | null | { skippedButton: HTMLButtonElement };
  const parentParagraphCache = new Map<HTMLElement, ParentParagraph>();
  let scopeRootsOverride: Set<Element> | null | undefined;
  const activeScopeRoots = () => scopeRootsOverride !== undefined ? (scopeRootsOverride ?? undefined) : state?.scope?.roots;
  const plain = (text: string) => text.replace(/\s+/g, ' ').trim();
  type AncestorInfo = {
    excluded: boolean;
    groupStop: boolean;
    button: HTMLButtonElement | null;
    tagged: HTMLElement | null;
    entry: HTMLElement | null;
  };
  const TAGGED_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TD', 'TH', 'BLOCKQUOTE', 'FIGCAPTION', 'DT', 'DD', 'DIV', 'SECTION', 'ARTICLE', 'MAIN']);
  const GROUP_STOP_ROLES = new Set(['toolbar', 'menubar', 'menu', 'tablist']);
  const ancestorCache = new Map<Element, AncestorInfo>();
  const clearScanCaches = () => {
    buttonKinds.clear();
    buttonInfo.clear();
    containerGroups.clear();
    directGroups.clear();
    ancestorCache.clear();
    parentParagraphCache.clear();
  };
  const ancestorsOf = (el: Element): AncestorInfo => {
    const hit = ancestorCache.get(el);
    if (hit !== undefined) return hit;
    const base = el.parentElement ? ancestorsOf(el.parentElement) : { excluded: false, groupStop: false, button: null, tagged: null, entry: null };
    const tag = el.tagName;
    const role = el.getAttribute('role');
    const info: AncestorInfo = {
      excluded: base.excluded || el.matches(excluded),
      groupStop: base.groupStop || tag === 'FORM' || (role !== null && GROUP_STOP_ROLES.has(role)),
      button: tag === 'BUTTON' ? (el as HTMLButtonElement) : base.button,
      tagged: TAGGED_TAGS.has(tag) ? (el as HTMLElement) : base.tagged,
      entry: tag === 'A' || role === 'button' ? (el as HTMLElement) : base.entry,
    };
    ancestorCache.set(el, info);
    return info;
  };
  const isExcluded = (el: Element): boolean => ancestorsOf(el).excluded;
  const inGroupStop = (el: Element): boolean => ancestorsOf(el).groupStop;

  const lineUp = new Map<Element, boolean>();
  const linesUpChildren = (element: Element) => {
    let row = lineUp.get(element);
    if (row === undefined) lineUp.set(element, row = /flex|grid/.test(getComputedStyle(element).display));
    return row;
  };

  // WHY: a style read after each write makes the page lay itself out again every time; on a long page that took seconds.
  const readLayout = (blocks: Block[]) => { for (const {element} of blocks) if (linesUpChildren(element) && element.parentElement) linesUpChildren(element.parentElement); };

  const boxInside = (from: HTMLElement, limit: HTMLElement) => {
    let element = from;
    while (element !== limit && element.parentElement && /^(?:inline|contents|ruby)/.test(getComputedStyle(element).display) && !linesUpChildren(element.parentElement)) element = element.parentElement;
    return element;
  };

  const hasChapterTimestamp = (text: string) => {
    const trimmed = text.trim();
    const stripped = trimmed
      .replace(/^(?:\[|\()?\d{1,2}(?::\d{2}){1,2}(?:\]|\))?(?!\d)/, '')
      .replace(/(?<!\d)(?:\[|\()?\d{1,2}(?::\d{2}){1,2}(?:\]|\))?$/, '')
      .replace(/(?:^|[\s(\[])\d{1,2}(?::\d{2}){1,2}(?:$|[\s)\]])/g, ' ')
      .trim();
    return stripped !== trimmed && /\p{L}/u.test(stripped) && !/^(?:a\.?m\.?|p\.?m\.?)$/i.test(stripped);
  };

  const countTextParts = (button: HTMLButtonElement) => {
    const boxes = new Set<Element>();
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const text = node as Text, parent = text.parentElement;
      if (!parent || !/\p{L}/u.test(text.data) || isExcluded(parent)) continue;
      if (parent.getClientRects().length === 0 || getComputedStyle(parent).visibility === 'hidden') continue;
      boxes.add(boxInside(parent, button));
      if (boxes.size >= 2) return 2;
    }
    return boxes.size;
  };

  const inspectButton = (button: HTMLButtonElement) => {
    const cached = buttonInfo.get(button);
    if (cached) return cached;
    const label = record.shownText(button, excluded);
    const words = record.wordsOf(button) ?? {innerText: button.innerText, textContent: button.textContent, others: []};
    const names = [label, plain(words.innerText || words.textContent || ''), ...words.others, plain(button.getAttribute('aria-label') ?? ''), plain(button.title)];
    const wordCount = label.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]{2}|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]*\p{L}[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]*/gu)?.length ?? 0;
    const acts = Boolean(button.form && button.type === 'submit') || names.some(name => guarded.test(name));
    const strong = !acts && (
      wordCount >= 5
      || !!button.closest('h1,h2,h3,h4,h5,h6')
      || !!button.querySelector('h1,h2,h3,h4,h5,h6,p,time')
      || hasChapterTimestamp(label)
      || (wordCount >= 3 && countTextParts(button) >= 2)
    );
    const info = { acts, strong };
    buttonInfo.set(button, info);
    return info;
  };
  const listGroupOf = (button: HTMLButtonElement): ButtonGroup | null => {
    if (inGroupStop(button)) return null;
    const parent = button.parentElement;
    if (!parent) return null;
    const wrapper = parent.matches('li,[role="listitem"]')
      ? parent
      : parent.children.length <= 2 && parent.parentElement && parent.parentElement !== document.body && [...parent.children].filter(c => c.tagName === 'BUTTON').length === 1
        ? parent
        : null;
    const container = wrapper?.parentElement;
    if (wrapper && container && !inGroupStop(container)) {
      let byTag = containerGroups.get(container);
      if (!byTag) { byTag = new Map(); containerGroups.set(container, byTag); }
      if (byTag.has(wrapper.tagName)) {
        const cached = byTag.get(wrapper.tagName) ?? null;
        if (cached) return cached;
      } else {
        const items = [...container.children].filter(c => c.getClientRects().length > 0);
        const buttons: HTMLButtonElement[] = [];
        const wrappers: Element[] = [];
        let other = 0;
        for (const item of items) {
          if (item.tagName !== wrapper.tagName) { if (!item.matches('h1,h2,h3,h4,h5,h6,header')) other++; continue; }
          const direct = [...item.children].filter((c): c is HTMLButtonElement => c.tagName === 'BUTTON');
          if (direct.length === 1) { buttons.push(direct[0]!); wrappers.push(item); }
          else other++;
        }
        const built: ButtonGroup | null = buttons.length >= 2 && other === 0
          ? { buttons, wrappers, inList: container.matches('ol,ul,[role="list"]') }
          : null;
        byTag.set(wrapper.tagName, built);
        if (built) return built;
      }
    }
    if (parent !== document.body) {
      if (directGroups.has(parent)) return directGroups.get(parent) ?? null;
      const visible = [...parent.children].filter(c => c.getClientRects().length > 0);
      const buttons = visible.filter((c): c is HTMLButtonElement => c.tagName === 'BUTTON');
      const nonButtons = visible.filter(c => c.tagName !== 'BUTTON');
      const built: ButtonGroup | null = buttons.length >= 2 && nonButtons.every(c => c.matches('h1,h2,h3,h4,h5,h6,header'))
        ? { buttons, inList: parent.matches('ol,ul,[role="list"]') }
        : null;
      directGroups.set(parent, built);
      return built;
    }
    return null;
  };

  const groupStatsOf = (group: ButtonGroup) => {
    if (group.stats) return group.stats;
    let strongCount = 0;
    let guardedCount = 0;
    for (const sibling of group.buttons) {
      const sibInfo = inspectButton(sibling);
      if (sibInfo.acts) guardedCount++;
      else if (sibInfo.strong) strongCount++;
    }
    let hasTwoTimed = false;
    if (guardedCount === 0 && strongCount < 2 && !(group.inList && strongCount >= 1) && group.wrappers) {
      let timed = 0;
      const untouchedPage = !state && !record.used;
      for (const w of group.wrappers) {
        if (untouchedPage && !(w.textContent ?? '').includes(':')) continue;
        if (hasChapterTimestamp(record.shownText(w, excluded)) && ++timed >= 2) { hasTwoTimed = true; break; }
      }
    }
    group.stats = { strongCount, guardedCount, hasTwoTimed };
    return group.stats;
  };

  // WHY: chapter lists, collapsible questions and whole cards are often one button around text to read; a short label such as "Captions on" is a control. Sibling short entries in a reading list or an explicitly targeted list are translated while guarded controls stay intact.
  const isContentButton = (button: HTMLButtonElement) => {
    const known = buttonKinds.get(button);
    if (known !== undefined) return known;
    const info = inspectButton(button);
    let content = info.strong;
    if (!info.acts && !content) {
      const roots = activeScopeRoots();
      if (roots?.has(button)) {
        content = true;
      } else {
        const group = listGroupOf(button);
        if (group) {
          const { strongCount, guardedCount, hasTwoTimed } = groupStatsOf(group);
          const insideTargetRoot = !!roots && [...roots].some(root => containsAcrossShadow(root, button));
          content = (guardedCount === 0 && (strongCount >= 2 || (group.inList && strongCount >= 1) || hasTwoTimed || insideTargetRoot))
            || (strongCount >= 3 && strongCount >= guardedCount * 3);
        }
      }
    }
    buttonKinds.set(button, content);
    return content;
  };

  const containsAcrossShadow = (ancestor: Element, node: Node): boolean => {
    if (ancestor.contains(node)) return true;
    let cur: Node | null = node.nodeType === 1 ? node : node.parentElement;
    while (cur && typeof cur.getRootNode === 'function') {
      const rootNode = cur.getRootNode();
      if (rootNode.nodeType === 11 && 'host' in rootNode) {
        const host = (rootNode as ShadowRoot).host;
        if (host === ancestor || ancestor.contains(host)) return true;
        cur = host;
        continue;
      }
      break;
    }
    return false;
  };

  const taggedOf = (parent: HTMLElement) => ancestorsOf(parent).tagged ?? parent;

  const resolveParentParagraph = (parent: HTMLElement): ParentParagraph => {
    const hit = parentParagraphCache.get(parent);
    if (hit !== undefined) return hit;
    let resolved: ParentParagraph = null;
    const anc = ancestorsOf(parent);
    if (!anc.excluded && parent.getClientRects().length > 0 && getComputedStyle(parent).visibility !== 'hidden') {
      const button = anc.button;
      if (button && !isContentButton(button)) {
        resolved = { skippedButton: button };
      } else {
        const tagged = anc.tagged ?? parent;
        if (button && tagged !== button && tagged.contains(button)) {
          resolved = boxInside(parent, button);
        } else {
          const entry = anc.entry;
          if (entry && tagged !== entry && tagged.contains(entry) && !/^(?:inline|contents|ruby)/.test(getComputedStyle(entry).display)) {
            resolved = linesUpChildren(entry) ? boxInside(parent, entry) : entry;
          } else {
            resolved = linesUpChildren(tagged) ? boxInside(parent, tagged) : tagged;
          }
        }
      }
    }
    parentParagraphCache.set(parent, resolved);
    return resolved;
  };

  // WHY: a translation added to a flex or grid box becomes one more column in it, so each column is its own paragraph; text in a button or block-level clickable entry stays in that entry and keeps its click.
  const paragraphOf = (text: Text): HTMLElement | null => {
    const parent = text.parentElement;
    if (!parent || !text.data.length) return null;
    const owner = resolveParentParagraph(parent);
    if (owner && 'skippedButton' in owner) {
      if (/\p{L}/u.test(text.data)) keptButtons.add(owner.skippedButton);
      return null;
    }
    return owner;
  };

  const readParagraphs = (root: Node = document.body, includeShadow = false) => {
    const groups = new Map<HTMLElement, Text[]>();
    const seenRoots = new Set<Node>();
    const walk = (treeRoot: Node) => {
      if (seenRoots.has(treeRoot)) return;
      seenRoots.add(treeRoot);
      const walker = document.createTreeWalker(treeRoot, NodeFilter.SHOW_TEXT);
      let node: Node | null;

      while ((node = walker.nextNode())) {
        const text = node as Text, element = paragraphOf(text);

        if (!element) continue;
        const list = groups.get(element) ?? []; list.push(text); groups.set(element, list);
      }

      if (includeShadow) {
        const scanChildren = (container: { children?: ArrayLike<Element> }) => {
          for (const child of Array.from(container.children ?? [])) {
            if (child.shadowRoot) walk(child.shadowRoot);
            scanChildren(child);
          }
        };
        if (treeRoot.nodeType === 1 && (treeRoot as Element).shadowRoot) walk((treeRoot as Element).shadowRoot!);
        scanChildren(treeRoot as { children?: ArrayLike<Element> });
      }
    };
    walk(root);

    for (const [element, nodes] of groups) if (!nodes.some((node, index) => /\p{L}/u.test(original(element, node, index)))) groups.delete(element);

    return groups;
  };

  const tooLarge = (nodes: Text[]) => nodes.length > 64 || nodes.reduce((n, s) => n + s.length, 0) > 12000;

  const fromViewport = (el: HTMLElement) => { const r = el.getBoundingClientRect();

 return r.bottom >= 0 && r.top < innerHeight ? 0 : Math.abs(r.top); };

  if (command.action === 'peek') {
    const found: TranslationReceipt['blocks'] = [];

    if (state && state.url === documentUrl()) {
      const done = [...state.blocks.values()].filter(b => b.segments.every(s => s.translation !== undefined)).length;

      return {document: state.token, language: state.language, ...looks(state), translated: done, remaining: state.blocks.size - done, unsupported: 0, blocks: []};
    }

    if (!state || state.url !== documentUrl()) {
      const paragraphs = [...readParagraphs()].filter(([, nodes]) => !tooLarge(nodes)).sort(([a], [b]) => fromViewport(a) - fromViewport(b));

      for (const [, nodes] of paragraphs.slice(0, command.maxBlocks ?? 8)) {
        const id = String(found.length + 1);
        found.push({id, segments: nodes.map((node, i) => ({id: `${id}:${i}`, text: node.data}))});
      }
    }

    return {document: '', language: command.language ?? '简体中文', ...looks(), translated: 0, remaining: found.length, unsupported: 0, blocks: found};
  }

  const stale = state && state.url !== documentUrl();
  const syncTranslatedAttr = (owned: State | undefined = state) => {
    const active = Boolean(owned && [...owned.blocks.values()].some(b => b.segments.some(s => s.translation !== undefined)));
    if (active) document.documentElement.dataset.bysTranslated = 'true';
    else delete document.documentElement.dataset.bysTranslated;
  };
  const restoreStale = () => { if (state && stale) { mutated = true; state.restore(); delete world.__bysTranslationState; state = undefined; syncTranslatedAttr(undefined); } };
  const checkDocument = () => {
    restoreStale();
    if (command.document && (stale || command.document !== state?.token)) throw new Error('网页已变化，这批译文未写入。请在当前页面重新翻译。');
  };
  checkDocument();

  // WHY: after the extension restarts, its earlier translation is still on the page but the record of the original words is gone. Lines added beside the text can be taken out; replaced text cannot be put back.
  const dropLost = () => {
    if (state || document.documentElement.dataset.bysTranslated !== 'true') return;
    if (!document.querySelector('[data-bys-translation="true"]')) throw new Error('页面上留着以前的译文，原文已经读不到了。请先刷新页面。');
    for (const el of document.querySelectorAll('[data-bys-translation]')) { el.remove(); mutated = true; }
    syncTranslatedAttr(undefined);
  };
  if (command.action === 'begin' || command.action === 'restore') dropLost();
  const songti = '"Songti SC", "STSong", "SimSun", serif';

  const restoreLook = (block: Block) => {
    for (const {element, property, value, priority, hadStyle, applied: ours} of block.overrides ?? []) {
      if (element.style.getPropertyValue(property) !== ours) continue;
      mutated = true;
      element.style.setProperty(property, value, priority);

      if (!hadStyle && !element.getAttribute('style')?.trim()) element.removeAttribute('style');
    }

    block.overrides = undefined;
  };

  const unmark = (block: Block) => { if (block.pendingMark) { mutated = true; block.pendingMark.remove(); block.pendingMark = undefined; } };

  const undo = (block: Block) => {
    unmark(block);

    if (block.output || block.segments.some(s => s.translation !== undefined && s.node.data === s.translation)) mutated = true;

    for (const s of block.segments) {
      if (s.translation !== undefined && s.node.data === s.translation) s.node.data = s.original;
      if (state?.ownerOf.get(s.node) === block) state.ownerOf.delete(s.node);
    }
    block.output?.remove();
    block.output = undefined;
    restoreLook(block);
  };

  const clear = () => { if (state?.blocks.size) mutated = true; state?.restore(); delete world.__bysTranslationState; syncTranslatedAttr(undefined); };

  const dropManual = () => { for (const el of document.querySelectorAll('[data-bys-translation="manual"]')) { el.remove(); mutated = true; } };

  if (command.action === 'restore') {
    clear(); dropManual();

    return {document: '', language: '', ...looks(), translated: 0, remaining: 0, unsupported: 0, blocks: []};
  }

  if (command.action === 'settle') {
    if (state && (!command.document || command.document === state.token)) {
      clearTimeout(state.markTimer);
      const owned = state;
      const release = () => { for (const b of owned.blocks.values()) unmark(b); };

      if (command.delayMs) owned.markTimer = setTimeout(release, command.delayMs);
      else release();
    }

    return {document: state?.token ?? '', language: state?.language ?? '', ...looks(state), translated: 0, remaining: 0, unsupported: 0, blocks: []};
  }

  const resolvePathHops = (hops: readonly TranslationTargetHop[]): Element | null => {
    let root: Document | ShadowRoot = document;
    let currentEl: Element | null = null;
    for (let i = 0; i < hops.length; i++) {
      const hop = hops[i]!;
      if (typeof hop === 'string') {
        try { currentEl = root.querySelector(hop); }
        catch { return null; }
      } else {
        const child: Element | null = root.children[hop.childIndex] ?? null;
        if (!child) return null;
        if (!hop.tail) currentEl = child;
        else {
          try { currentEl = child.querySelector(`:scope > ${hop.tail}`); }
          catch { return null; }
        }
      }
      if (!currentEl) return null;
      if (i < hops.length - 1) {
        if (!currentEl.shadowRoot) return null;
        root = currentEl.shadowRoot;
      }
    }
    return currentEl;
  };

  const resolveScopeTarget = (spec: ResolvedTranslationTarget): Element => {
    const sideagent = (globalThis as typeof globalThis & { __sideagent?: { refs?: Map<number, Element>; dom?: { resolve?: (target: string) => Element | null } } }).__sideagent;
    if (spec.kind === 'path') {
      const el = resolvePathHops(spec.hops);
      if (!el || !el.isConnected) throw new Error(`目标引用 ${spec.raw} 已失效，未翻译页面。请重新 snapshot 后重试。`);
      return el;
    }
    if (spec.kind === 'ref') {
      const el = sideagent?.refs?.get(spec.n);
      if (!el || !el.isConnected) throw new Error(`目标引用 ${spec.raw} 已失效，未翻译页面。请重新 snapshot 后重试。`);
      return el;
    }
    if (spec.kind === 'selector') {
      let matches: NodeListOf<Element>;
      try { matches = document.querySelectorAll(spec.selector); }
      catch { throw new Error(`无效的目标选择器：${spec.raw}，未翻译页面。`); }
      if (!matches.length) throw new Error(`找不到目标元素 ${spec.raw}，未翻译页面。`);
      if (matches.length > 1) throw new Error(`目标选择器 ${spec.raw} 在页面上匹配到 ${matches.length} 处，请传入更精确的 @ref 或唯一选择器，未翻译页面。`);
      return matches[0]!;
    }
    const el = sideagent?.dom?.resolve?.(spec.target) ?? null;
    if (!el || !el.isConnected) throw new Error(`找不到目标元素 ${spec.raw}，未翻译页面。`);
    return el;
  };

  const fallbackTargetSpecs = (rawTargets: readonly string[]): ResolvedTranslationTarget[] => rawTargets.map(raw => {
    const trimmed = raw.trim();
    const refMatch = /^@e?(\d+)$/i.exec(trimmed);
    if (refMatch) return { raw, kind: 'ref', n: Number(refMatch[1]) };
    if (trimmed.startsWith('loc=css:')) return { raw, kind: 'selector', selector: trimmed.slice('loc=css:'.length).trim() };
    if (/^(?:loc=|xpath=|text=)/.test(trimmed)) return { raw, kind: 'domops', target: trimmed };
    return { raw, kind: 'selector', selector: trimmed };
  });

  const collectScopedGroups = (targetEntries: ReadonlyArray<{ element: Element }>, hasQuotes: boolean) => {
    // WHY: when only explicit element targets are requested (no text quotes), scanning full document.body wastes >100ms on large pages for paragraphs outside the target subtrees.
    const groups = hasQuotes ? readParagraphs() : new Map<HTMLElement, Text[]>();
    const scannedScopedRoots = new Set<Node>();
    for (const { element: targetEl } of targetEntries) {
      const rootNode = targetEl.getRootNode();
      const scanRoot: Node = rootNode.nodeType === 11 ? rootNode : targetEl;
      if (scannedScopedRoots.has(scanRoot)) continue;
      scannedScopedRoots.add(scanRoot);
      for (const [el, nodes] of readParagraphs(scanRoot, true)) {
        const existing = groups.get(el);
        if (!existing || (!hasQuotes && scanRoot.nodeType === 1 && containsAcrossShadow(scanRoot as Element, el))) {
          groups.set(el, nodes);
        } else if (!hasQuotes) {
          const seen = new Set(existing);
          for (const node of nodes) {
            if (!seen.has(node)) { existing.push(node); seen.add(node); }
          }
        }
      }
    }
    return groups;
  };

  const resolveScope = () => {
    if (!command.scope) return undefined;
    if (new URL(command.scope.url).href !== location.href) throw new Error('原文对应的网址已变化，未翻译页面。');
    const targetSpecs = command.scope.targets?.length
      ? (resolvedTargets?.length === command.scope.targets.length ? resolvedTargets : fallbackTargetSpecs(command.scope.targets))
      : [];
    const targetEntries = targetSpecs.map(spec => ({ raw: spec.raw, element: resolveScopeTarget(spec) }));
    const roots = targetEntries.length ? new Set(targetEntries.map(entry => entry.element)) : undefined;
    scopeRootsOverride = roots ?? null;
    clearScanCaches();
    keptButtons.clear();

    const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
    const hasQuotes = Boolean(command.scope.quotes?.length);
    const groups = collectScopedGroups(targetEntries, hasQuotes);
    const paragraphs = [...groups].map(([element, nodes]) => ({
      element, nodes, text: hasQuotes ? normalize(nodes.map((node, index) => original(element, node, index)).join('')) : '',
    }));
    const scope: Scope = { url: location.href, targets: new Map(), ...(roots ? { roots } : {}) };
    const oversizedElements = new Set<HTMLElement>();

    for (const { raw, element: targetEl } of targetEntries) {
      if (isExcluded(targetEl)) throw new Error(`目标元素 ${raw} 属于输入框或代码区，不在页面上翻译。`);
      const matched: Array<{ element: HTMLElement; nodes: Text[] }> = [];
      for (const p of paragraphs) {
        if (containsAcrossShadow(targetEl, p.element)) {
          matched.push({ element: p.element, nodes: p.nodes });
          continue;
        }
        const scopedNodes = p.nodes.filter(node => containsAcrossShadow(targetEl, node));
        if (scopedNodes.length && scopedNodes.some(node => /\p{L}/u.test(original(p.element, node, p.nodes.indexOf(node))))) {
          matched.push({ element: targetEl as HTMLElement, nodes: scopedNodes });
        }
      }
      if (!matched.length) {
        const enclosingButton = targetEl.closest('button');
        if (enclosingButton && !isContentButton(enclosingButton)) keptButtons.add(enclosingButton);
        const isButton = targetEl.matches('button') || [...keptButtons].some(btn => containsAcrossShadow(targetEl, btn) || containsAcrossShadow(btn, targetEl));
        throw new Error(isButton ? `目标元素 ${raw} 是操作按钮，不在页面上翻译。` : `目标元素 ${raw} 中没有可翻译的文字，未翻译页面。`);
      }
      const usable = matched.filter(({ nodes }) => !tooLarge(nodes));
      if (!usable.length) throw new Error(`目标元素 ${raw} 中的段落太长，无法在页面上翻译，未翻译页面。`);
      for (const { element, nodes } of matched) {
        if (tooLarge(nodes)) { oversizedElements.add(element); continue; }
        scope.targets.set(element, nodes.map((node, index) => ({ node, original: original(element, node, index) })));
      }
    }
    if (oversizedElements.size) scope.skipped = oversizedElements.size;

    const compact = (text: string) => text.replace(/\s+/g, '');

    // WHY: a quote may run across the columns of one entry, such as its time, title and summary.
    const acrossColumns = (quote: string, pool: typeof paragraphs = paragraphs) => {
      const entries = new Map<HTMLElement, typeof paragraphs>();
      for (const p of pool) {
        const entry = p.element.closest<HTMLElement>('button') ?? taggedOf(p.element);
        if (entry !== p.element) entries.set(entry, [...(entries.get(entry) ?? []), p]);
      }
      const found = [...entries].flatMap(([entry, parts]) => {
        let text = '';
        const spans = new Map<HTMLElement, [number, number]>();
        const walker = document.createTreeWalker(entry, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.parentElement?.closest(excluded)) continue;
          const part = parts.find(p => p.nodes.includes(node as Text)), from = text.length;
          text += compact(part ? original(part.element, node as Text, part.nodes.indexOf(node as Text)) : (node as Text).data);
          if (part) spans.set(part.element, [spans.get(part.element)?.[0] ?? from, text.length]);
        }
        const start = text.indexOf(quote);
        return start < 0 ? [] : [parts.filter(p => { const [from, to] = spans.get(p.element)!; return from < start + quote.length && to > start; })];
      });
      return found.length === 1 ? found[0]! : [];
    };

    const targetPool = targetEntries.length ? paragraphs.filter(p => scope.targets.has(p.element)) : [];
    for (const quote of command.scope.quotes ?? []) {
      const direct = paragraphs.filter(p => p.text.includes(normalize(quote)));
      if (direct.length > 1 && targetEntries.length && direct.some(p => scope.targets.has(p.element))) continue;
      const matches = direct.length ? direct : (acrossColumns(compact(quote)).length ? acrossColumns(compact(quote)) : acrossColumns(compact(quote), targetPool));
      const excerpt = `「${[...normalize(quote)].slice(0, 40).join('')}」`;
      if (direct.length > 1) throw new Error(`原文摘录没有唯一对应的段落，请核对原文，未翻译页面。${excerpt}在页面上有 ${direct.length} 处，请引用更完整的一句。`);
      if (!matches.length) {
        const inButton = [...keptButtons].some(button => compact(button.textContent ?? '').includes(compact(quote)));
        throw new Error(`原文摘录没有唯一对应的段落，请核对原文，未翻译页面。${excerpt}${inButton ? '是操作按钮上的字，不在页面上翻译。' : '没有找到。'}`);
      }
      for (const { element, nodes } of matches) {
        if (tooLarge(nodes)) throw new Error(`${excerpt}所在的段落太长，无法在页面上翻译，未翻译页面。`);
        scope.targets.set(element, nodes.map((node, index) => ({ node, original: original(element, node, index) })));
      }
    }

    // WHY: normalize combined target/quote entries into non-overlapping text-node ownership only when another entry actually covers the same text nodes (never drop a nested <p> owning distinct text nodes inside a <div> with direct text).
    for (const [el, saved] of [...scope.targets]) {
      const subsumed = [...scope.targets.entries()].some(([otherEl, otherSaved]) =>
        otherEl !== el
        && otherSaved.length >= saved.length
        && saved.every(s => otherSaved.some(o => o.node === s.node))
        && (otherSaved.length > saved.length || containsAcrossShadow(otherEl, el)),
      );
      if (subsumed) scope.targets.delete(el);
    }

    if (state && !stale && (
      command.language && command.language !== state.language || looksDifferent(state)
    )) throw new Error('局部翻译不能改动已有译文的语言或显示方式，请先还原译文。');

    return scope;
  };
  const scope = resolveScope();
  scopeRootsOverride = undefined;
  clearScanCaches();
  if (command.action === 'begin' && !scope) dropManual();

  if (command.action === 'begin' && state && command.language && state.language !== command.language) { clear(); state = undefined; }

  if (!state) {
    if (command.action !== 'begin') throw new Error('当前页面还没有译文，请先翻译页面。');
    const dropBlock = (owned: State, element: HTMLElement, block: Block) => {
      if (block.segments.every(s => s.translation !== undefined)) owned.reverted.set(element, (owned.reverted.get(element) ?? 0) + 1);
      undo(block); owned.blocks.delete(element);
      syncTranslatedAttr(owned);
    };
    state = {
      token: newToken(), url: documentUrl(), language: command.language ?? '简体中文',
      ...looks(command), next: 0,
      blocks: new Map(), ownerOf: new WeakMap(), reverted: new Map(), observer: new MutationObserver(() => {}), restore: () => {},
      pageChanged: () => {}, dirty: true, scannedAt: 0, scanCost: 0, skipped: 0, controls: 0,
      rankedAtScrollY: NaN, rankedAtHeight: -1,
    };
    const owned = state;
    state.restore = () => { clearTimeout(owned.markTimer); owned.observer.disconnect();

 for (const b of owned.blocks.values()) undo(b); owned.blocks.clear(); owned.reverted.clear(); delete document.documentElement.dataset.bysTranslated; };

    world.__bysTranslationState = state;
    state.pageChanged = () => {
      owned.dirty = true;

      if (owned.url !== documentUrl()) { owned.restore();

 if (world.__bysTranslationState === owned) delete world.__bysTranslationState;

 return; }

      for (const [element, block] of owned.blocks) {
        if (!element.isConnected || block.segments.some(s => !s.node.isConnected || !element.contains(s.node) || s.node.data !== (owned.mode === 'translated' ? s.translation ?? s.original : s.original)) || (owned.mode === 'bilingual' && !!block.output && !block.output.isConnected)) {
          dropBlock(owned, element, block);
        }
      }
    };
    state.observer = new MutationObserver(state.pageChanged);
    state.observer.observe(document.documentElement, {subtree: true, childList: true, characterData: true});
  }

  const current = state;

  const noteChanges = () => { if (current.observer.takeRecords().length) current.pageChanged(); };
  noteChanges();

  if (command.action === 'begin') current.reverted.clear();
  const bindScope = () => {
    if (!current.scope) return;
    if (current.scope.url !== location.href) throw new Error('原文对应的网址已变化，未写入译文。');
    const groups = new Map<HTMLElement, Text[]>();
    for (const [element, saved] of current.scope.targets) {
      const byParagraph = readParagraphs(element, true);
      let nodes = byParagraph.get(element);
      if (!nodes) {
        const owners = [...byParagraph.entries()].filter(([owner]) => containsAcrossShadow(owner, element));
        if (owners.length === 1) {
          nodes = owners[0]![1];
        } else if (saved.length) {
          const matchedGroups = [...byParagraph.values()].filter(group => saved.some(s => group.includes(s.node)));
          if (matchedGroups.length === 1) nodes = matchedGroups[0];
        }
      }
      if (!nodes || nodes.length !== saved.length || saved.some((s, i) => s.node !== nodes[i] || original(element, s.node, i) !== s.original)) throw new Error('原文段落已变化，未写入译文。');
      groups.set(element, nodes);
    }

    return groups;
  };
  const startScope = () => {
    if (command.action !== 'begin') return;
    if (scope || current.scope) current.token = newToken();
    current.scope = scope;
    if (scope) {
      const shadowRoots = new Set<Node>();
      for (const el of scope.targets.keys()) {
        const rootNode = el.getRootNode();
        if (rootNode.nodeType === 11) shadowRoots.add(rootNode);
      }
      for (const sr of shadowRoots) current.observer.observe(sr, { subtree: true, childList: true, characterData: true });
    }
  };
  startScope();
  const scopedGroups = bindScope();
  const inScope = (element: HTMLElement) => current.scope?.targets.has(element) ?? true;

  const lookStyles = () => [
    ...(current.fontFamily === 'songti' ? [['font-family', songti]] : []),
    ...(current.color === 'original' ? [] : [['color', current.color]]),
  ] as Array<[string, string]>;

  const render = (block: Block) => {
    mutated = true;

    if (block.segments.every(s => s.translation !== undefined)) unmark(block);
    block.output?.remove(); block.output = undefined; block.unplaced = false;

    for (const segment of block.segments) segment.node.data = current.mode === 'translated' ? segment.translation ?? segment.original : segment.original;

    if (current.mode === 'bilingual') {
      restoreLook(block);

      if (!block.segments.every(s => s.translation !== undefined)) return;
      const output = document.createElement('span');
      output.dataset.bysTranslation = 'true';
      output.lang = current.language === '简体中文' ? 'zh-CN' : current.language;
      output.style.cssText = 'display:block;white-space:pre-wrap;line-height:1.6;margin-block:0.35em 0.65em;overflow-wrap:anywhere;text-align:inherit;';

      for (const [property, value] of lookStyles()) output.style.setProperty(property, value, 'important');

      if (current.fontSize) output.style.fontSize = `${current.fontSize}px`;

      for (const segment of block.segments) {
        const anchor = segment.node.parentElement?.closest('a');

        if (anchor && anchor !== block.element && /^(https?:|mailto:|tel:)/i.test(anchor.href)) {
          const link = document.createElement('a'); link.setAttribute('href', anchor.getAttribute('href')!);
          link.target = anchor.target; link.rel = anchor.rel;

          for (const [property] of lookStyles()) link.style.setProperty(property, 'inherit', 'important');
          link.textContent = segment.translation!; output.append(link);
        } else output.append(document.createTextNode(segment.translation!));
      }

      const {element} = block, around = element.parentElement;

      if (!linesUpChildren(element)) element.append(output);
      else if (around && !linesUpChildren(around) && !element.matches('button,a,summary,[role="button"],[role="link"],[role="tab"],li,td,th,dt,dd,main,body')) element.after(output);
      else {
        output.style.gridColumn = '1 / -1'; output.style.flex = '1 1 auto';
        let last: Node = block.segments.at(-1)!.node;
        while (last.parentNode !== element) last = last.parentNode!;
        element.insertBefore(output, last.nextSibling);
      }
      block.output = output;
    } else if (!block.overrides) {
      const override = (element: HTMLElement, property: string, value: string, priority: string) => {
        const {style} = element, saved = {element, property, value: style.getPropertyValue(property), priority: style.getPropertyPriority(property), hadStyle: element.hasAttribute('style')};
        style.setProperty(property, value, priority);

        return {...saved, applied: style.getPropertyValue(property)};
      };
      const elements = new Set([block.element, ...block.segments.map(s => s.node.parentElement!).filter(Boolean)]);
      block.overrides = [
        ...[...elements].flatMap(element => lookStyles().map(([property, value]) => override(element, property, value, 'important'))),
        ...(current.fontSize ? [override(block.element, 'font-size', `${current.fontSize}px`, '')] : []),
      ].reverse();
    }
  };

  // WHY: a page can squeeze an added line to a character or two whatever its styles say, so its real width is read once everything is in place; a translation nobody can read is taken out and reported.
  const dropSqueezed = (written: Block[]) => {
    const squeezed = written.filter(({output, segments}) => {
      if (!output) return false;
      const box = output.getBoundingClientRect(), em = parseFloat(getComputedStyle(output).fontSize);
      if (!box.height || box.width >= em * 6 || box.height <= em * 4) return false;
      const source = document.createRange();
      source.setStartBefore(segments[0]!.node); source.setEndAfter(segments.at(-1)!.node);
      return source.getBoundingClientRect().width > box.width * 2;
    });

    for (const block of squeezed) { block.output!.remove(); block.output = undefined; block.unplaced = true; }

    return squeezed.length;
  };

  const applyDisplay = () => {
    if (scope || lookKeys.every(key => command[key] === undefined)) return;
    if (current.scope && [...current.blocks.values()].some(b => !inScope(b.element) && b.segments.some(s => s.translation !== undefined))) {
      if (looksDifferent(current)) throw new Error('页面上还有其他范围的译文，无法只切换当前几段的显示方式。');
      return;
    }
    for (const block of current.blocks.values()) restoreLook(block);

    for (const key of lookKeys) if (command[key] !== undefined) Object.assign(current, {[key]: command[key]});

    const shown = [...current.blocks.values()].filter(block => block.segments.every(s => s.translation !== undefined));
    readLayout(shown);
    for (const block of shown) render(block);
    dropSqueezed(shown);
  };
  applyDisplay();

  const ownsSegment = (element: HTMLElement, node: Text) => {
    const owner = paragraphOf(node);
    return owner === element || Boolean(owner && current.scope?.targets.has(element) && containsAcrossShadow(owner, element));
  };

  if (command.action === 'apply') {
    const translations = new Map(command.translations!.map(t => [t.id, t.text]));
    const affected = [...current.blocks.values()].filter(b => inScope(b.element) && b.segments.some(s => translations.has(s.id)));

    if (translations.size !== command.translations!.length) throw new Error('译文段落标识重复，未写入页面。');
    const unchanged = affected.filter(b => b.element.isConnected && b.segments.every(s => {
      if (!translations.has(s.id) || !s.node.isConnected || !b.element.contains(s.node)) return false;
      if (s.node.data !== (current.mode === 'translated' ? s.translation ?? s.original : s.original)) return false;
      return ownsSegment(b.element, s.node);
    }));

    if (unchanged.length < affected.length) current.dirty = true;

    for (const {segments} of unchanged) for (const s of segments) s.translation = translations.get(s.id)!;
    record.noteTranslations(unchanged.map(b => b.segments));
    readLayout(unchanged);
    for (const block of unchanged) {
      render(block);
      applied++;
    }
    applied -= dropSqueezed(unchanged);
    syncTranslatedAttr(current);
  }

  const syncBlocks = () => {
    const groups = scopedGroups ?? readParagraphs();
    let skipped = 0;

    for (const [element, nodes] of groups) {
      if (!inScope(element)) continue;
      let block = current.blocks.get(element);

      if (block && (block.segments.length !== nodes.length || block.segments.some((s, i) => s.node !== nodes[i] || s.node.data !== (current.mode === 'translated' ? s.translation ?? s.original : s.original)))) {
        if (block.segments.every(s => s.translation !== undefined)) current.reverted.set(element, (current.reverted.get(element) ?? 0) + 1);
        undo(block); current.blocks.delete(element); block = undefined;
      }

      if (block) continue;

      if (tooLarge(nodes) || (current.reverted.get(element) ?? 0) >= 2) { skipped++; continue; }

      // WHY: narrower/broader scope overlapping an already-translated block must restore and release the old owner first so original text is preserved; WeakMap lookup avoids O(B^2) Map cloning across thousands of blocks.
      for (const node of nodes) {
        const otherBlock = current.ownerOf.get(node);
        if (otherBlock && otherBlock.element !== element && current.blocks.get(otherBlock.element) === otherBlock) {
          undo(otherBlock);
          current.blocks.delete(otherBlock.element);
        }
      }

      const id = String(++current.next);
      const segments = nodes.map((node, i) => ({id: `${id}:${i}`, node, original: node.data}));
      const created: Block = {id, element, segments};
      for (const segment of segments) {
        record.segmentOf.set(segment.node, segment);
        current.ownerOf.set(segment.node, created);
      }
      current.blocks.set(element, created);
    }

    for (const [element, block] of current.blocks) if (inScope(element) && !groups.has(element)) { undo(block); current.blocks.delete(element); }
    syncTranslatedAttr(current);

    return skipped;
  };
  const scanPage = () => {
    const startedAt = performance.now();
    clearScanCaches();
    record.notePageText();
    keptButtons.clear();
    current.skipped = syncBlocks() + (current.scope?.skipped ?? 0);
    current.controls = scopedGroups ? 0 : keptButtons.size;
    current.dirty = false;
    current.rankedAtHeight = -1;
    current.scannedAt = performance.now();
    current.scanCost = current.scannedAt - startedAt;
  };

  const eligibleBlocks = () => [...current.blocks.values()].filter(b => inScope(b.element));
  const untranslated = (blocks: Block[]) => blocks.filter(b => !b.segments.every(s => s.translation !== undefined));

  // WHY: reading the whole page for every few paragraphs made a long page take minutes; text the page adds or changes is read at once, text only revealed by styles within twenty times what a reading costs, and always before saying that nothing is left.
  const refreshPage = () => {
    if (scopedGroups || command.action === 'begin' || current.dirty || performance.now() - current.scannedAt > current.scanCost * 20 || !untranslated(eligibleBlocks()).length) scanPage();
  };
  refreshPage();

  let eligible = eligibleBlocks();
  let pending = untranslated(eligible);
  let measuredViewportThisCall = false;
  const nearestFirst = () => {
    if (command.action === 'apply') return;
    const sy = typeof scrollY === 'number' ? scrollY : 0;
    if (current.rankedAtScrollY !== sy || current.rankedAtHeight !== innerHeight || pending.some(b => b.rank === undefined)) {
      measuredViewportThisCall = true;
      for (const b of pending) {
        const d = fromViewport(b.element);
        b.nearViewport = d < innerHeight * 2;
        b.rank = b.nearViewport ? d : b.segments.length > 12 || b.segments.reduce((n, s) => n + s.original.length, 0) > 1000 ? innerHeight * 2 : innerHeight * 2 + d;
      }
      current.rankedAtScrollY = sy;
      current.rankedAtHeight = innerHeight;
    }
    pending.sort((a, b) => a.rank! - b.rank!);
  };
  nearestFirst();

  const nextBatch = () => {
    const picked: Block[] = [], busy = new Set(command.exclude ?? []);
    let chars = 0, segments = 0;

    if (command.action === 'collect') for (const block of pending) {
      if (busy.has(block.id)) continue;
      const size = block.segments.reduce((n, s) => n + s.original.length, 0);

      if (picked.length && (picked.length >= (command.maxBlocks ?? 8) || chars + size > 1000 || segments + block.segments.length > 14)) break;
      picked.push(block);
      chars += size; segments += block.segments.length;
    }

    return picked;
  };

  const asRead = (block: Block) => block.segments.every(s => s.node.isConnected && s.node.data === s.original && ownsSegment(block.element, s.node));

  // WHY: the page may have hidden this text, or marked it not to be translated, since it was read; then it must not be sent to the model.
  const checkedBatch = () => {
    const picked = nextBatch();
    if (command.action !== 'collect' || picked.length && picked.every(asRead)) return picked;
    scanPage();
    eligible = eligibleBlocks();
    pending = untranslated(eligible);
    nearestFirst();

    return nextBatch();
  };
  const pickedBlocks = checkedBatch();
  const blocks: TranslationReceipt['blocks'] = pickedBlocks.map(block => ({id: block.id, segments: block.segments.map(s => ({id: s.id, text: s.original}))}));

  const syncPendingMarks = () => {
    if (command.action !== 'begin' && command.action !== 'collect' && command.action !== 'apply') return;
    // WHY: inserting thousands of animated skeleton spans across offscreen viewports (or mutating offscreen blocks on every collect right before apply) forces repeated full-document synchronous layout reflows; mark all blocks on short pages and near-viewport blocks whenever scanned or scrolled on huge pages.
    if (command.action === 'begin' || measuredViewportThisCall) {
      const markAll = pending.length <= 64;
      const unmarked = pending.filter(block => (markAll || block.nearViewport) && !block.pendingMark?.isConnected && !linesUpChildren(block.element));
      for (const block of unmarked) {
        if (!document.getElementById('sideagent-translation-style')) {
          const style = document.createElement('style'); style.id = 'sideagent-translation-style';
          style.textContent = '@keyframes sideagent-translation-wait{from{background-position:200% 0}to{background-position:0 0}}@media (prefers-reduced-motion:reduce){[data-bys-translation="pending"]{animation:none!important}}';
          (document.head ?? document.documentElement).append(style);
        }

        const mark = document.createElement('span');
        mark.dataset.bysTranslation = 'pending'; mark.setAttribute('aria-hidden', 'true');
        mark.style.cssText = 'display:block;height:0.6em;width:min(78%,36em);margin-block:0.45em 0.55em;border-radius:999px;background:linear-gradient(90deg,rgba(107,140,199,.22),rgba(107,140,199,.07),rgba(107,140,199,.22));background-size:200% 100%;animation:sideagent-translation-wait 1.4s linear infinite;pointer-events:none;';
        block.element.append(mark); block.pendingMark = mark; mutated = true;
      }
    }

    clearTimeout(current.markTimer);
    const owned = current;
    current.markTimer = setTimeout(() => {
      for (const b of owned.blocks.values()) unmark(b);
    }, 185_000);
  };
  syncPendingMarks();

  const unplaced = eligible.filter(b => b.unplaced).length;
  const keptLabels = () => current.controls ? {controls: current.controls} : {};
  const receipt: Omit<TranslationReceipt, 'tabId'> = {document: current.token, language: current.language, ...looks(current),
    translated: eligible.length - pending.length - unplaced, remaining: pending.length, unsupported: current.skipped + unplaced, blocks, ...keptLabels()};

  if (command.action === 'apply') receipt.applied = applied;
  current.observer.takeRecords();

  return receipt;
  } catch (error) {
    return {error: error instanceof Error ? error.message : String(error), executionFact: mutated ? 'unknown' : 'not_executed'};
  }
}
