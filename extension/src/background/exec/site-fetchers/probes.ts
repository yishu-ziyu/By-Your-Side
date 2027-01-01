import type { CollectionRead } from "../../../../../shared/site-collections.js";
import type { Post, PostContent } from "../../../../../shared/site-views.js";
import type { ShadowErrorEntry, ShadowErrorsProbe } from "../../../../../shared/site-fetchers/dev-errors.js";

export function probeShadowErrors(): ShadowErrorsProbe | null {
  try {
    const KNOWN_FRAMEWORKS: Record<string, string> = {
      "nextjs-portal": "Next.js",
      "vite-error-overlay": "Vite",
      "webpack-dev-server-client-overlay": "Webpack",
      "nuxt-error-overlay": "Nuxt",
    };
    const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "svg", "TEMPLATE"]);
    const BLOCK_TAGS = new Set(["DIV", "P", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "LI", "TR", "SECTION", "ARTICLE", "HEADER", "FOOTER"]);
    const ERROR_SIGNAL = /(?:error|exception|failed|uncaught|unhandled|syntaxerror|typeerror|referenceerror|at\s+\S+\s*\()/i;

    const readText = (root: Node, maxChars: number, skipHosts?: Set<Element>): string => {
      const parts: string[] = [];
      let len = 0;
      const walkText = (node: Node, depth: number): void => {
        if (depth > 20 || len >= maxChars) return;
        if (node.nodeType === Node.TEXT_NODE) {
          const t = node.textContent ?? "";
          if (t) { parts.push(t); len += t.length; }
          return;
        }
        if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as Element;
          if (SKIP_TAGS.has(el.tagName) || skipHosts?.has(el) || el.hasAttribute("data-sideagent-overlay")) return;
          if (el.tagName === "BR") { parts.push("\n"); len += 1; return; }
          const block = BLOCK_TAGS.has(el.tagName);
          if (block) { parts.push("\n"); len += 1; }
          if (el.shadowRoot) walkText(el.shadowRoot, depth + 1);
          for (const child of el.childNodes) walkText(child, depth + 1);
          if (block) { parts.push("\n"); len += 1; }
          return;
        }
        for (const child of node.childNodes) walkText(child, depth + 1);
      };
      walkText(root, 0);
      return parts
        .join("")
        .replace(/\r\n?/g, "\n")
        .replace(/[ \t\u00A0]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, maxChars);
    };

    const pickText = (sr: ShadowRoot, selector: string, maxChars: number): string | undefined => {
      const el = sr.querySelector(selector);
      if (!el) return undefined;
      const text = readText(el, maxChars);
      return text || undefined;
    };

    const pickAllText = (sr: ShadowRoot, selector: string, maxChars: number): string | undefined => {
      const nodes = sr.querySelectorAll(selector);
      if (!nodes.length) return undefined;
      const lines: string[] = [];
      let used = 0;
      for (const node of nodes) {
        const t = readText(node, maxChars - used);
        if (!t) continue;
        lines.push(t);
        used += t.length + 1;
        if (used >= maxChars) break;
      }
      const joined = lines.join("\n").trim();
      return joined || undefined;
    };

    const classifyOverlay = (el: Element, sr: ShadowRoot, rawText: string): string | null => {
      const tag = el.tagName.toLowerCase();
      const known = KNOWN_FRAMEWORKS[tag];
      if (tag === "nextjs-portal") {
        const hasDialog = Boolean(
          sr.querySelector("[data-nextjs-dialog],[data-nextjs-codeframe],[data-nextjs-call-stack-frame],[data-nextjs-error-message],[role=alertdialog],[role=dialog]"),
        );
        return (hasDialog && rawText.length >= 5) || (rawText.length >= 10 && ERROR_SIGNAL.test(rawText)) ? known! : null;
      }
      if (known) return rawText.length >= 5 ? known : null;
      const idClass = `${el.id ?? ""} ${typeof el.className === "string" ? el.className : ""}`.toLowerCase();
      const genericHit =
        tag.includes("error-overlay") ||
        idClass.includes("error-overlay") ||
        Boolean(sr.querySelector("[data-nextjs-dialog],.vite-error-overlay,.error-overlay"));
      if (genericHit && rawText.length >= 10) return "Dev Overlay";
      return null;
    };

    const overlays: ShadowErrorEntry[] = [];
    const overlayHosts = new Set<Element>();
    let visited = 0;
    const MAX_VISITED = 4_000;

    const scan = (root: ParentNode, depth: number): void => {
      if (depth > 8 || visited >= MAX_VISITED || overlays.length >= 5) return;
      const stack: Element[] = [];
      for (const child of root.children) stack.push(child);
      while (stack.length && visited < MAX_VISITED && overlays.length < 5) {
        const el = stack.pop()!;
        visited += 1;
        if (SKIP_TAGS.has(el.tagName) || el.hasAttribute("data-sideagent-overlay")) continue;
        if (el.shadowRoot) {
          const sr = el.shadowRoot;
          const rawText = readText(sr, 20_000);
          const framework = classifyOverlay(el, sr, rawText);
          if (framework) {
            overlayHosts.add(el);
            const title = pickText(sr, "h1,h2,[data-nextjs-dialog-header],.plugin,.window-title,[data-nextjs-error-title]", 400);
            const message = pickText(sr, ".message-body,.message,[data-nextjs-error-message],[data-nextjs-dialog-body] p,.error-message,[data-error-message]", 2_000);
            const file = pickText(sr, ".file,.file-link,[data-nextjs-codeframe-header],.location", 400);
            const codeFrame = pickText(sr, ".frame,[data-nextjs-codeframe],pre.code-frame,code.code-frame", 4_000);
            const multiStack = pickAllText(sr, "[data-nextjs-call-stack-frame]", 6_000);
            const singleStack = multiStack ?? pickText(sr, ".stack,[data-nextjs-call-stack-container],pre.stack,pre", 6_000);
            const stackText = singleStack && singleStack !== codeFrame ? singleStack : undefined;
            overlays.push({
              framework,
              ...(title ? { title } : {}),
              ...(message ? { message } : {}),
              ...(file ? { file } : {}),
              ...(codeFrame ? { codeFrame } : {}),
              ...(stackText ? { stack: stackText } : {}),
              ...(rawText ? { rawText } : {}),
            });
            continue;
          }
          scan(sr, depth + 1);
        }
        for (let i = el.children.length - 1; i >= 0; i--) {
          stack.push(el.children[i]!);
        }
      }
    };

    if (document.documentElement) scan(document.documentElement, 0);
    if (!overlays.length) return null;

    const pageExcerpt = document.body ? readText(document.body, 1_500, overlayHosts) : "";
    return {
      overlays,
      ...(pageExcerpt ? { pageExcerpt } : {}),
    };
  } catch {
    return null;
  }
}

export function probeGitHubEmbedded(): {
  blobRawLines?: string[];
  blobTruncated?: true;
  conversationTruncated?: true;
  embeddedPayloads?: unknown[];
  title?: string;
  state?: string;
  author?: string;
  body?: string;
  comments?: Array<{ author?: string; createdAt?: string; body: string }>;
} | null {
  try {
    const MAX_SCRIPT_CHARS = 400_000;
    const embeddedPayloads: unknown[] = [];
    let blobRawLines: string[] | undefined;
    let blobTruncated = false;

    const scripts = document.querySelectorAll<HTMLScriptElement>(
      'script[data-target="react-app.embeddedData"],script[type="application/json"][data-target="react-partial.embeddedData"]',
    );

    const compactPayload = (parsed: Record<string, unknown>): Record<string, unknown> | null => {
      const payload = typeof parsed.payload === "object" && parsed.payload !== null
        ? (parsed.payload as Record<string, unknown>)
        : parsed;
      const blob = typeof payload.blob === "object" && payload.blob !== null
        ? (payload.blob as Record<string, unknown>)
        : null;
      if (blob && Array.isArray(blob.rawLines) && blob.rawLines.every((line): line is string => typeof line === "string")) {
        blobRawLines = blob.rawLines.slice(0, 10_000);
        blobTruncated = blob.rawLines.length > 10_000;
        return null;
      }
      if (payload.issue || payload.pullRequest || payload.pull_request || payload.preloadedQueries || payload.diffSummaries) {
        return { payload };
      }
      return null;
    };

    let inspected = 0;
    for (const script of scripts) {
      if (inspected >= 6) break;
      inspected += 1;
      const raw = script.textContent ?? "";
      if (!raw || raw.length > MAX_SCRIPT_CHARS) continue;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          const picked = compactPayload(parsed as Record<string, unknown>);
          if (picked) embeddedPayloads.push(picked);
        }
      } catch {
      }
    }

    const textOf = (el: Element | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
    const blockTextOf = (el: Element | null): string => (el instanceof HTMLElement ? el.innerText : el?.textContent ?? "").trim();

    const title = textOf(document.querySelector('[data-testid="issue-title"],.js-issue-title,.gh-header-title .markdown-title,h1 bdi')) || undefined;
    const state = textOf(document.querySelector('[data-testid="header-state"],.gh-header-meta .State,.State')) || undefined;
    const author = textOf(document.querySelector('[data-testid="issue-body-header-author"],.gh-header-meta .author')) || undefined;
    const mainBodyEl = document.querySelector('[data-testid="issue-body-viewer"] .markdown-body,[data-testid="issue-body"] .markdown-body,.js-command-palette-issue-body .comment-body,.comment-body.markdown-body');
    let conversationTruncated = false;
    const clip = (text: string, max: number): string => { if (text.length > max) conversationTruncated = true; return text.slice(0, max); };
    const body = clip(blockTextOf(mainBodyEl), 40_000) || undefined;

    const comments: Array<{ author?: string; createdAt?: string; body: string }> = [];
    const seenBodies = new Set<Element>(mainBodyEl ? [mainBodyEl] : []);
    const containers = document.querySelectorAll('.js-comment-container,[data-testid="issue-comment"],.timeline-comment');
    for (const container of containers) {
      if (comments.length >= 100) { conversationTruncated = true; break; }
      const bodyEl = container.querySelector('.markdown-body,.comment-body');
      if (!bodyEl || seenBodies.has(bodyEl)) continue;
      seenBodies.add(bodyEl);
      const commentBody = clip(blockTextOf(bodyEl), 12_000);
      if (!commentBody || (body && commentBody === body && comments.length === 0)) continue;
      const commentAuthor = textOf(container.querySelector('.author,[data-testid="avatar-link"]')) || undefined;
      const timeEl = container.querySelector("relative-time,time");
      const createdAt = timeEl?.getAttribute("datetime") ?? (textOf(timeEl) || undefined);
      comments.push({
        ...(commentAuthor ? { author: commentAuthor } : {}),
        ...(createdAt ? { createdAt } : {}),
        body: commentBody,
      });
    }

    if (!blobRawLines && !embeddedPayloads.length && !title && !body && !comments.length) return null;
    return {
      ...(blobRawLines ? { blobRawLines } : {}),
      ...(blobTruncated ? { blobTruncated: true as const } : {}),
      ...(conversationTruncated ? { conversationTruncated: true as const } : {}),
      ...(embeddedPayloads.length ? { embeddedPayloads } : {}),
      ...(title ? { title } : {}),
      ...(state ? { state } : {}),
      ...(author ? { author } : {}),
      ...(body ? { body } : {}),
      ...(comments.length ? { comments } : {}),
    };
  } catch {
    return null;
  }
}

export function probeFeishuState(): {
  title?: string;
  docxToken?: string;
  block_map?: Record<string, unknown>;
  block_sequence?: string[];
} | null {
  try {
    const win = window as unknown as Record<string, unknown>;
    const asRec = (v: unknown): Record<string, unknown> | null =>
      typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    const asStr = (v: unknown): string => (typeof v === "string" ? v : "");

    const candidates = [
      asRec(win.DATA),
      asRec(win.__INITIAL_STATE__),
      asRec(win.__SSR_DATA__),
    ].filter((x): x is Record<string, unknown> => x !== null);

    let title = "";
    let docxToken = "";
    let rawMap: Record<string, unknown> | null = null;
    let rawSeq: string[] | undefined;

    for (const root of candidates) {
      const clientVars = asRec(root.clientVars);
      const clientData = asRec(clientVars?.data) ?? asRec(root.data) ?? root;
      const docInfo = asRec(root.doc_info) ?? asRec(root.wiki_info) ?? asRec(clientData.doc_info);
      if (!title) title = asStr(clientData.title) || asStr(docInfo?.title) || asStr(root.title);
      if (!docxToken) docxToken = asStr(docInfo?.obj_token) || asStr(clientData.obj_token) || asStr(root.obj_token);
      if (!rawMap) {
        const bm = asRec(clientData.block_map) ?? asRec(root.block_map);
        if (bm) rawMap = bm;
      }
      if (!rawSeq && Array.isArray(clientData.block_sequence)) {
        rawSeq = clientData.block_sequence.filter((x): x is string => typeof x === "string").slice(0, 2_000);
      }
    }

    let safeMap: Record<string, unknown> | undefined;
    if (rawMap) {
      const out: Record<string, unknown> = {};
      let count = 0;
      let totalSize = 0;
      for (const [key, val] of Object.entries(rawMap)) {
        if (count >= 2_000 || totalSize >= 300_000) break;
        try {
          const serialized = JSON.stringify(val);
          if (!serialized || totalSize + serialized.length > 300_000) continue;
          out[key] = JSON.parse(serialized) as unknown;
          totalSize += serialized.length;
          count += 1;
        } catch {
        }
      }
      if (count > 0) safeMap = out;
    }

    if (!safeMap && !docxToken) return null;
    return {
      ...(title ? { title } : {}),
      ...(docxToken ? { docxToken } : {}),
      ...(safeMap ? { block_map: safeMap } : {}),
      ...(rawSeq?.length ? { block_sequence: rawSeq } : {}),
    };
  } catch {
    return null;
  }
}

export function probeYuqueState(): {
  title?: string;
  body?: string;
  content?: string;
  bookId?: string | number;
  slug?: string;
} | null {
  try {
    const win = window as unknown as Record<string, unknown>;
    const appData = typeof win.appData === "object" && win.appData !== null ? (win.appData as Record<string, unknown>) : null;
    if (!appData) return null;
    const doc = typeof appData.doc === "object" && appData.doc !== null ? (appData.doc as Record<string, unknown>) : null;
    const book = typeof appData.book === "object" && appData.book !== null ? (appData.book as Record<string, unknown>) : null;
    const title = typeof doc?.title === "string" ? doc.title.slice(0, 500) : undefined;
    const body = typeof doc?.body === "string" ? doc.body.slice(0, 300_000) : undefined;
    const content = typeof doc?.content === "string" ? doc.content.slice(0, 300_000) : undefined;
    const rawBookId = doc?.book_id ?? book?.id;
    const bookId = typeof rawBookId === "string" || typeof rawBookId === "number" ? rawBookId : undefined;
    const slug = typeof doc?.slug === "string" ? doc.slug.slice(0, 200) : undefined;
    if (!title && !body && !content && bookId === undefined) return null;
    return {
      ...(title ? { title } : {}),
      ...(body ? { body } : {}),
      ...(content ? { content } : {}),
      ...(bookId !== undefined ? { bookId } : {}),
      ...(slug ? { slug } : {}),
    };
  } catch {
    return null;
  }
}

export function probeNotionState(): {
  title?: string;
  recordMap?: { block: Record<string, unknown> };
} | null {
  try {
    const win = window as unknown as Record<string, unknown>;
    const asRec = (v: unknown): Record<string, unknown> | null =>
      typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

    let rawRecordMap: Record<string, unknown> | null = null;
    const nextData = asRec(win.__NEXT_DATA__);
    const pageProps = asRec(asRec(nextData?.props)?.pageProps);
    if (asRec(pageProps?.recordMap)) rawRecordMap = asRec(pageProps?.recordMap);
    if (!rawRecordMap && asRec(win.__recordMap)) rawRecordMap = asRec(win.__recordMap);

    if (!rawRecordMap) {
      const script = document.getElementById("__NEXT_DATA__");
      const raw = script?.textContent ?? "";
      if (raw && raw.length <= 400_000) {
        try {
          const parsed = asRec(JSON.parse(raw));
          const parsedProps = asRec(asRec(parsed?.props)?.pageProps);
          rawRecordMap = asRec(parsedProps?.recordMap);
        } catch {
        }
      }
    }

    const rawBlocks = asRec(rawRecordMap?.block);
    if (!rawBlocks) return null;

    const safeBlocks: Record<string, unknown> = {};
    let count = 0;
    let totalSize = 0;
    for (const [key, entry] of Object.entries(rawBlocks)) {
      if (count >= 2_000 || totalSize >= 300_000) break;
      const rec = asRec(entry);
      const val = asRec(rec?.value) ?? rec;
      if (!val || typeof val.type !== "string") continue;
      const compact = {
        value: {
          id: typeof val.id === "string" ? val.id : key,
          type: val.type,
          ...(asRec(val.properties) ? { properties: val.properties } : {}),
          ...(asRec(val.format) ? { format: val.format } : {}),
          ...(Array.isArray(val.content) ? { content: val.content.filter((c): c is string => typeof c === "string") } : {}),
        },
      };
      try {
        const serialized = JSON.stringify(compact);
        if (!serialized || totalSize + serialized.length > 300_000) continue;
        safeBlocks[key] = JSON.parse(serialized) as unknown;
        totalSize += serialized.length;
        count += 1;
      } catch {
      }
    }

    if (count === 0) return null;
    return {
      title: document.title || undefined,
      recordMap: { block: safeBlocks },
    };
  } catch {
    return null;
  }
}

export interface XThreadProbe {
  url: string;
  profile?: { name: string; bio: string };
  article?: {
    title?: string;
    authorName?: string;
    authorHandle?: string;
    timestamp?: string;
    html?: string;
    text?: string;
  };
  tweets: Post[];
  nearby?: PostContent[];
}

export function probeXThread(mode?: CollectionRead): XThreadProbe | null {
  try {
    const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "svg", "TEMPLATE"]);
    const index = mode === "index";
    const requested = location.pathname.match(/^\/\w+\/status\/(\d+)/)?.[1];
    const focal = mode && mode !== "discussion" ? requested : undefined;
    const MAX_TWEETS = index ? 5 : 40;
    const MAX_TWEET_CHARS = 20_000;
    const MAX_ARTICLE_CHARS = 250_000;

    const isNoise = (el: Element): boolean =>
      Boolean(el.closest('[data-testid="sidebarColumn"], aside, nav'));

    const collapseSpaces = (raw: string): string =>
      raw
        .replace(/\r\n?/g, "\n")
        .replace(/[ \t\u00A0]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

    const readRichText = (root: Element | null, maxChars: number, onClip?: () => void): string => {
      if (!root) return "";
      const parts: string[] = [];
      let len = 0;
      const walk = (node: Node, depth: number): void => {
        if (depth > 24 || len >= maxChars) { onClip?.(); return; }
        if (node.nodeType === Node.TEXT_NODE) {
          const val = node.textContent ?? "";
          if (val) { parts.push(val); len += val.length; }
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node as Element;
        if (SKIP_TAGS.has(el.tagName)) return;
        if (el.tagName === "BR") { parts.push("\n"); len += 1; return; }
        if (el.tagName === "IMG") {
          const alt = el.getAttribute("alt")?.trim() ?? "";
          if (alt) { parts.push(alt); len += alt.length; }
          return;
        }
        for (const child of el.childNodes) walk(child, depth + 1);
      };
      walk(root, 0);
      if (len > maxChars) onClip?.();
      return collapseSpaces(parts.join("")).slice(0, maxChars);
    };

    const parseAuthor = (userNameEl: Element | null): { authorName?: string; authorHandle?: string } => {
      if (!userNameEl) return {};
      const tokens: string[] = [];
      const walk = (node: Node, depth: number): void => {
        if (depth > 12 || tokens.length >= 20) return;
        if (node.nodeType === Node.TEXT_NODE) {
          const t = (node.textContent ?? "").replace(/\s+/g, " ").trim();
          if (t) tokens.push(t);
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node as Element;
        if (SKIP_TAGS.has(el.tagName) || el.tagName === "TIME") return;
        for (const child of el.childNodes) walk(child, depth + 1);
      };
      walk(userNameEl, 0);

      let authorHandle: string | undefined;
      let authorName: string | undefined;
      for (const token of tokens) {
        if (!authorHandle && /^@[A-Za-z0-9_]{1,30}$/.test(token)) {
          authorHandle = token;
          continue;
        }
        if (!authorName && token !== "·" && !token.startsWith("@")) {
          authorName = token;
        }
      }
      if (!authorHandle) {
        for (const link of userNameEl.querySelectorAll<HTMLAnchorElement>("a[href]")) {
          const href = link.getAttribute("href") ?? "";
          const match = /^\/([A-Za-z0-9_]{1,30})\/?$/.exec(href);
          if (match) { authorHandle = `@${match[1]!}`; break; }
        }
      }
      return {
        ...(authorName ? { authorName: authorName.slice(0, 120) } : {}),
        ...(authorHandle ? { authorHandle } : {}),
      };
    };

    const extractTimeAndStatus = (container: Element, excluded: Element | null): { statusId?: string; timestamp?: string } => {
      let statusId: string | undefined;
      let timestamp: string | undefined;
      for (const link of container.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]')) {
        if (excluded && excluded.contains(link)) continue;
        const href = link.getAttribute("href") ?? "";
        const m = /\/status\/(\d+)/.exec(href);
        if (!m) continue;
        const timeEl = link.querySelector("time");
        if (timeEl) {
          statusId = m[1]!;
          timestamp = timeEl.getAttribute("datetime") ?? ((timeEl.textContent ?? "").trim() || undefined);
          break;
        }
        if (!statusId && /^\/\w+\/status\/\d+\/(photo|video)\/\d+/.test(href)) statusId = m[1]!;
      }
      if (!timestamp) {
        for (const timeEl of container.querySelectorAll("time")) {
          if (excluded && excluded.contains(timeEl)) continue;
          timestamp = timeEl.getAttribute("datetime") ?? ((timeEl.textContent ?? "").trim() || undefined);
          if (timestamp) break;
        }
      }
      // WHY: Format only verified DOM times for reading. The ISO join between the date and hour resembles a secret in page text.
      if (timestamp && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(timestamp)) {
        timestamp = timestamp.slice(0, 10) + " " + timestamp.slice(11, 19) + " UTC";
      }
      return { ...(statusId ? { statusId } : {}), ...(timestamp ? { timestamp } : {}) };
    };

    const media = (container: Element, excluded: Element | null, statusId?: string) => {
      const photos = new Set<string>(), links = new Set<string>();
      const images: string[] = [];
      const outside = (n: Element) => !excluded?.contains(n);
      for (const a of container.querySelectorAll<HTMLAnchorElement>('a[href]')) {
        if (!outside(a)) continue;
        const path = a.getAttribute("href") || "";
        const photo = path.match(/^\/(\w+)\/status\/(\d+)\/photo\/(\d+)/);
        if (photo && photo[2] === statusId && photos.size < 4) {
          photos.add("https://x.com" + photo[0]);
          const src = a.querySelector<HTMLImageElement>("img")?.src;
          // SAFETY: Only public media paths with known presentation parameters, never arbitrary signed image URLs.
          if (src && /^https:\/\/pbs\.twimg\.com\/media\/[\w-]+(?:\.[a-z]+)?(?:\?format=[a-z]+&name=[\w-]+)?$/i.test(src) && src.length < 180 && !images.includes(src)) images.push(src);
        }
        if (a.closest('[data-testid=tweetText]') && /^https:\/\//.test(path) && path.length <= 400 && links.size < 10) links.add(path);
      }
      const videos = [...container.querySelectorAll('[data-testid=videoPlayer],video:not([data-testid=videoPlayer] video)')].filter(outside).length;
      return { photos: [...photos], images, videos, links: [...links], needsExpansion: !!firstOutside(container, '[data-testid=tweet-text-show-more-link]', excluded) };
    };

    const permalink = (handle?: string, id?: string) => handle && id && /^@\w+$/.test(handle) ? "https://x.com/" + handle.slice(1) + "/status/" + id : undefined;

    const findQuoteContainer = (articleEl: Element): Element | null => {
      const explicit = articleEl.querySelector('[data-testid="quoteTweet"], article[data-testid="tweet"]');
      if (explicit && explicit !== articleEl) return explicit;
      const block = articleEl.querySelector('div[role="link"]:has([data-testid="User-Name"])');
      if (block && !block.contains(articleEl.querySelector('[data-testid="User-Name"]'))) return block;
      const textNodes = Array.from(articleEl.querySelectorAll('[data-testid="tweetText"]'));
      if (textNodes.length >= 2) {
        const second = textNodes[1]!;
        let cur: Element | null = second.parentElement;
        while (cur && cur !== articleEl) {
          if (cur.getAttribute("role") === "link" || cur.getAttribute("tabindex") === "0" || cur.tagName === "BLOCKQUOTE") {
            if (!cur.contains(textNodes[0]!)) return cur;
          }
          cur = cur.parentElement;
        }
        if (second.parentElement && !second.parentElement.contains(textNodes[0]!)) {
          return second.parentElement;
        }
        return second;
      }
      return null;
    };

    const firstOutside = (root: Element, selector: string, excluded: Element | null): Element | null => {
      for (const node of root.querySelectorAll(selector)) {
        if (!excluded || !excluded.contains(node)) return node;
      }
      return null;
    };

    const scope =
      document.querySelector('[data-testid="primaryColumn"]') ??
      document.querySelector("main") ??
      document.body;
    if (!scope) return null;

    let article: XThreadProbe["article"];

    const articleView = scope.querySelector('[data-testid="twitterArticleRichTextView"]');
    if (index && articleView) return null;
    if (!mode && articleView && !isNoise(articleView)) {
      const articleRoot = articleView.closest('[data-testid="twitterArticleReadView"]') ?? scope;
      const titleEl = articleRoot.querySelector('[data-testid="twitter-article-title"], h1');
      const titleText = titleEl && !isNoise(titleEl) ? collapseSpaces(titleEl.textContent ?? "").slice(0, 300) : "";
      const author = parseAuthor(articleRoot.querySelector('[data-testid="User-Name"]'));
      const timeEl = articleRoot.querySelector("time");
      const timestamp = timeEl?.getAttribute("datetime") ?? (collapseSpaces(timeEl?.textContent ?? "") || undefined);
      const clone = articleView.cloneNode(true) as HTMLElement;
      for (const junk of clone.querySelectorAll("script, style, noscript, svg, nav, button")) junk.remove();
      const html = clone.innerHTML.slice(0, MAX_ARTICLE_CHARS);
      const text = readRichText(articleView, MAX_ARTICLE_CHARS);
      if (html.trim() || text) {
        article = {
          ...(titleText ? { title: titleText } : {}),
          ...author,
          ...(timestamp ? { timestamp } : {}),
          ...(html.trim() ? { html } : {}),
          ...(text ? { text } : {}),
        };
      }
    }

    // WHY: Only use a short group already rendered under a post. A sidebar, ad or quote must never become another reply.
    function shortContext(root: Element, postId: string): PostContent[] {
      const nodes = root.querySelectorAll('article[data-testid="tweet"]');
      if (nodes.length > 7) return [];
      const rows: PostContent[] = [];
      let reached = false, chars = 0;
      for (const node of nodes) {
        if (isNoise(node) || !node.getClientRects().length || node.parentElement?.closest("article") ||
            node.closest('[data-testid="placementTracking"]') || node.querySelector('[data-testid="promotedIndicator"]')) continue;
        const quote = findQuoteContainer(node);
        const { statusId } = extractTimeAndStatus(node,quote);
        if (statusId === postId) { reached = true; continue; }
        if (!reached || !statusId || rows.some(p => p.statusId === statusId)) continue;
        const author = parseAuthor(firstOutside(node,'[data-testid="User-Name"]',quote));
        const href = permalink(author.authorHandle,statusId);
        const text = readRichText(firstOutside(node,'[data-testid="tweetText"]',quote),321);
        if (!href || !text) continue;
        chars += text.length + href.length + 48;
        if (text.length > 320 || chars > 850 || node.querySelector('[data-testid=tweet-text-show-more-link]')) return [];
        rows.push({...author,statusId,text,permalink:href});
      }
      return rows;
    }

    function readPosts(scope: Element) {
      const tweets: XThreadProbe["tweets"] = [];

      for (const articleEl of scope.querySelectorAll('article[data-testid="tweet"]')) {
        if (tweets.length >= MAX_TWEETS) break;
        if (isNoise(articleEl) || articleEl.closest('[data-testid="placementTracking"]') || articleEl.querySelector('[data-testid="promotedIndicator"]')) continue;
        if (articleEl.parentElement?.closest('article[data-testid="tweet"]')) continue;

        const quoteEl = findQuoteContainer(articleEl);
        const { statusId, timestamp } = extractTimeAndStatus(articleEl, quoteEl);
        if (focal && statusId !== focal) continue;
        if (index && (!statusId || tweets.some(t => t.statusId === statusId))) continue;
        const author = parseAuthor(firstOutside(articleEl, '[data-testid="User-Name"]', quoteEl));
        let clipped = false;
        const mainText = readRichText(firstOutside(articleEl, '[data-testid="tweetText"]', quoteEl), index ? (focal ? 2501 : 241) : MAX_TWEET_CHARS, () => { clipped = true; });

        let quoted: PostContent | undefined;
        if (quoteEl && (!index || focal)) {
          const quoteTextEl = quoteEl.matches('[data-testid="tweetText"]')
            ? quoteEl
            : quoteEl.querySelector('[data-testid="tweetText"]');
          let quoteClipped = false;
          const quoteText = readRichText(quoteTextEl, index ? 851 : MAX_TWEET_CHARS, () => { quoteClipped = true; });
          if (quoteText || quoteEl.querySelector("time, [data-testid=tweetPhoto], video")) {
            const quoteAuthor = parseAuthor(quoteEl.querySelector('[data-testid="User-Name"]'));
            const { timestamp: quoteTime, statusId: quoteId } = extractTimeAndStatus(quoteEl, null);
            quoted = {
              ...quoteAuthor,
              statusId: quoteId, permalink: permalink(quoteAuthor.authorHandle, quoteId),
              ...media(quoteEl, null, quoteId),
              ...(quoteClipped ? { needsExpansion: true } : {}),
              ...(quoteTime ? { timestamp: quoteTime } : {}),
              text: quoteText,
            };
          }
        }

        const assets = media(articleEl, quoteEl, statusId);
        if (!mainText && !quoted && !assets.photos.length && !assets.videos) continue;
        const engagement = firstOutside(articleEl, '[role=group][aria-label]', quoteEl)?.getAttribute("aria-label")?.slice(0, 230);
        const context = firstOutside(articleEl, '[data-testid=socialContext]', quoteEl)?.textContent || "";
        tweets.push({
          ...(statusId ? { statusId } : {}),
          ...author,
          ...(timestamp ? { timestamp } : {}),
          text: mainText,
          ...assets, ...(clipped ? { needsExpansion: true } : {}), permalink: permalink(author.authorHandle, statusId),
          ...(engagement ? { engagement } : {}),
          ...(/^(?:Pinned|置顶|已置頂)/i.test(context.trim()) ? { pinned: true } : {}), // WHY: hardcode-ok X renders pinned status as a localized label, not a data field.
          ...(quoted ? { quoted } : {}),
        });
        if (focal) break;
      }

      return tweets;
    }

    // WHY: X's newer /i/history bookmarks and likes layout uses plain semantic <article> nodes without data-testid="tweet".
    function readHistoryArticles(scope: Element): XThreadProbe["tweets"] {
      const tweets: XThreadProbe["tweets"] = [];
      const seen = new Set<string>();
      const statusLinkRe = /^\/([A-Za-z0-9_]{1,30})\/status\/(\d+)(?:\/|$)/;
      const limit = index ? (focal ? 2501 : 241) : MAX_TWEET_CHARS;

      const formatStamp = (raw: string | undefined): string | undefined => {
        if (!raw) return undefined;
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(raw)) {
          return raw.slice(0, 10) + " " + raw.slice(11, 19) + " UTC";
        }
        return raw.length <= 32 ? raw : undefined;
      };

      const metaOf = (el: Element, excluded: Element | null) => {
        let handle: string | undefined;
        let statusId: string | undefined;
        let timestamp: string | undefined;
        for (const a of el.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]')) {
          if (excluded?.contains(a)) continue;
          const m = statusLinkRe.exec(a.getAttribute("href") ?? "");
          if (!m) continue;
          if (!statusId) { handle = `@${m[1]!}`; statusId = m[2]!; }
          if (m[2] === statusId && !timestamp) {
            const timeEl = a.querySelector("time");
            const rawStamp = timeEl?.getAttribute("datetime") ?? collapseSpaces(timeEl?.textContent ?? a.textContent ?? "");
            timestamp = formatStamp(rawStamp || undefined);
          }
        }
        if (!handle) {
          for (const a of el.querySelectorAll<HTMLAnchorElement>("a[href]")) {
            if (excluded?.contains(a)) continue;
            const m = /^\/([A-Za-z0-9_]{1,30})\/?$/.exec(a.getAttribute("href") ?? "");
            if (m) { handle = `@${m[1]!}`; break; }
          }
        }
        let authorName: string | undefined;
        if (handle) {
          const profilePath = `/${handle.slice(1).toLowerCase()}`;
          for (const a of el.querySelectorAll<HTMLAnchorElement>("a[href]")) {
            if (excluded?.contains(a)) continue;
            if ((a.getAttribute("href") ?? "").toLowerCase() !== profilePath) continue;
            const label = collapseSpaces(a.textContent ?? "");
            if (label && !label.startsWith("@")) { authorName = label.slice(0, 120); break; }
          }
        }
        return { handle, statusId, timestamp, authorName };
      };

      const bodyTextOf = (el: Element, excluded: Element | null, meta: { authorName?: string; handle?: string; timestamp?: string }, maxChars: number) => {
        const clone = el.cloneNode(true) as Element;
        if (excluded) {
          for (const nested of clone.querySelectorAll("article")) nested.remove();
        }
        for (const junk of clone.querySelectorAll("script, style, noscript, svg, nav, button")) junk.remove();
        const parts: string[] = [];
        const walkLines = (node: Node, depth: number) => {
          if (depth > 24) return;
          if (node.nodeType === Node.TEXT_NODE) {
            const val = node.textContent ?? "";
            if (val) parts.push(val);
            return;
          }
          if (node.nodeType !== Node.ELEMENT_NODE) return;
          const elem = node as Element;
          const block = /^(?:DIV|P|BR|LI|SECTION|HEADER|FOOTER|BLOCKQUOTE|H[1-6])$/.test(elem.tagName);
          if (block) parts.push("\n");
          for (const child of elem.childNodes) walkLines(child, depth + 1);
          if (block) parts.push("\n");
        };
        walkLines(clone, 0);
        let raw = collapseSpaces(parts.join(""));
        const stripHeader = () => {
          for (const prefix of [meta.authorName, meta.handle, "·", meta.timestamp, "Show original", "Rate this translation:"]) {
            if (prefix && raw.startsWith(prefix)) { raw = raw.slice(prefix.length).trim(); return true; }
          }
          const trans = /^Translated from [A-Za-z ]+\n?/.exec(raw);
          if (trans) { raw = raw.slice(trans[0].length).trim(); return true; }
          return false;
        };
        for (let guard = 0; guard < 12 && stripHeader(); guard += 1) continue;
        return { text: raw.slice(0, maxChars), clipped: raw.length > maxChars };
      };

      for (const outer of scope.querySelectorAll("article")) {
        if (tweets.length >= MAX_TWEETS) break;
        if (isNoise(outer) || outer.parentElement?.closest("article") || outer.closest('[data-testid="placementTracking"]') || outer.querySelector('[data-testid="promotedIndicator"]')) continue;

        const firstInner = outer.querySelector("article");
        const outerMeta = metaOf(outer, firstInner);
        const outerOwnBody = firstInner ? bodyTextOf(outer, firstInner, outerMeta, 80).text : "";
        const innerIsQuote = !!firstInner && !!outerMeta.statusId && outerOwnBody.length > 0;

        const mainRoot = innerIsQuote ? outer : (firstInner ?? outer);
        const quoteRoot = innerIsQuote ? firstInner : mainRoot.querySelector("article");
        const directMeta = metaOf(mainRoot, quoteRoot);
        const mainMeta = {
          handle: directMeta.handle ?? outerMeta.handle,
          statusId: directMeta.statusId ?? outerMeta.statusId,
          timestamp: directMeta.timestamp ?? outerMeta.timestamp,
          authorName: directMeta.authorName ?? outerMeta.authorName,
        };
        if (!mainMeta.statusId || !mainMeta.handle || seen.has(mainMeta.statusId)) continue;
        if (focal && mainMeta.statusId !== focal) continue;
        seen.add(mainMeta.statusId);

        const { text, clipped } = bodyTextOf(mainRoot, quoteRoot, mainMeta, limit);
        let quoted: PostContent | undefined;
        if (quoteRoot && (!index || focal)) {
          const qMeta = metaOf(quoteRoot, null);
          const qBody = bodyTextOf(quoteRoot, null, qMeta, index ? 851 : MAX_TWEET_CHARS);
          if (qBody.text) {
            quoted = {
              ...(qMeta.authorName ? { authorName: qMeta.authorName } : {}),
              ...(qMeta.handle ? { authorHandle: qMeta.handle } : {}),
              ...(qMeta.statusId ? { statusId: qMeta.statusId } : {}),
              ...(qMeta.timestamp ? { timestamp: qMeta.timestamp } : {}),
              permalink: permalink(qMeta.handle, qMeta.statusId),
              ...media(quoteRoot, null, qMeta.statusId),
              ...(qBody.clipped ? { needsExpansion: true } : {}),
              text: qBody.text,
            };
          }
        }

        const assets = media(outer, quoteRoot, mainMeta.statusId);
        if (!text && !quoted && !assets.photos.length && !assets.videos) continue;
        tweets.push({
          statusId: mainMeta.statusId,
          ...(mainMeta.authorName ? { authorName: mainMeta.authorName } : {}),
          authorHandle: mainMeta.handle,
          ...(mainMeta.timestamp ? { timestamp: mainMeta.timestamp } : {}),
          text,
          ...assets,
          ...(clipped ? { needsExpansion: true } : {}),
          permalink: permalink(mainMeta.handle, mainMeta.statusId),
          ...(quoted ? { quoted } : {}),
        });
        if (focal) break;
      }
      return tweets;
    }

    const classic = readPosts(scope);
    const tweets = classic.length ? classic : readHistoryArticles(scope);
    const name = requested ? "" : readRichText(scope.querySelector('[data-testid=UserName]'), 160);
    if (!article && tweets.length === 0 && !name) return null;
    return {
      url: location.href,
      ...(name ? { profile: { name, bio: readRichText(scope.querySelector('[data-testid=UserDescription]'), 500) } } : {}),
      ...(article ? { article } : {}),
      ...(index && focal && tweets.length ? {nearby:shortContext(scope, focal)} : {}),
      tweets,
    };
  } catch {
    return null;
  }
}

export function probeWeChatArticle(): {
  title?: string;
  author?: string;
  publishTime?: string;
  contentHtml?: string;
  truncated?: boolean;
} | null {
  try {
    const MAX_HTML = 350_000;
    const cleanText = (raw: string | null | undefined): string =>
      (raw ?? "").replace(/\s+/g, " ").trim();

    const metaContent = (selector: string): string =>
      cleanText(document.querySelector<HTMLMetaElement>(selector)?.content);

    const title =
      cleanText(document.getElementById("activity-name")?.textContent) ||
      cleanText(document.querySelector(".rich_media_title")?.textContent) ||
      metaContent('meta[property="og:title"]') ||
      undefined;

    const author =
      cleanText(document.getElementById("js_name")?.textContent) ||
      cleanText(document.querySelector(".rich_media_meta_nickname")?.textContent) ||
      metaContent('meta[name="author"]') ||
      undefined;

    const publishTime =
      cleanText(document.getElementById("publish_time")?.textContent) ||
      cleanText(document.getElementById("js_publish_time")?.textContent) ||
      undefined;

    const contentEl = document.getElementById("js_content");
    if (!contentEl) return null;

    const clone = contentEl.cloneNode(true) as HTMLElement;
    for (const junk of clone.querySelectorAll(
      "script, style, noscript, iframe, .qr_code_pc, #js_pc_qr_code, .reward_area, #js_reward_area, .reward_qrcode_area, #js_toobar3, .rich_media_tool, #js_tags, .js_related_articles, .related_article, .wx_follow_context, mp-common-profile, mp-common-mpaudio",
    )) {
      junk.remove();
    }

    const plainCheck = cleanText(clone.textContent);
    if (!plainCheck) return null;

    const rawHtml = clone.innerHTML;
    const truncated = rawHtml.length > MAX_HTML;
    const contentHtml = rawHtml.slice(0, MAX_HTML);

    return {
      ...(title ? { title: title.slice(0, 400) } : {}),
      ...(author ? { author: author.slice(0, 200) } : {}),
      ...(publishTime ? { publishTime: publishTime.slice(0, 120) } : {}),
      contentHtml,
      ...(truncated ? { truncated: true } : {}),
    };
  } catch {
    return null;
  }
}

interface ZhihuProbe {
  question?: {
    id?: string;
    title?: string;
    detailHtml?: string;
    excerpt?: string;
    answerCount?: number;
  };
  answers?: Array<{
    id?: string;
    questionId?: string;
    authorName?: string;
    voteupCount?: number;
    createdTime?: number;
    updatedTime?: number;
    contentHtml?: string;
    excerpt?: string;
  }>;
  article?: {
    id?: string;
    title?: string;
    authorName?: string;
    voteupCount?: number;
    created?: number;
    updated?: number;
    contentHtml?: string;
    excerpt?: string;
  };
  answersTruncated?: boolean;
  scriptTruncated?: boolean;
}

export function probeZhihuInitialData(): ZhihuProbe | null {
  try {
    const MAX_SCRIPT_CHARS = 500_000;
    const MAX_ANSWERS = 20;
    const MAX_ANSWER_HTML = 40_000;
    const MAX_ARTICLE_HTML = 250_000;
    const MAX_TOTAL_HTML = 360_000;

    const asRec = (v: unknown): Record<string, unknown> | null =>
      typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    const asStr = (v: unknown): string => (typeof v === "string" ? v : "");
    const asNum = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const idStr = (v: unknown): string | undefined =>
      typeof v === "string" && v ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : undefined;
    const cleanText = (raw: string | null | undefined): string => (raw ?? "").replace(/\s+/g, " ").trim();
    const inModal = (el: Element): boolean => Boolean(el.closest('.Modal-wrapper, .SignFlowModal, [role="dialog"]'));

    const qMatch = /^\/question\/(\d+)(?:\/answer\/(\d+))?/.exec(location.pathname);
    const pMatch = /^\/p\/(\d+)/.exec(location.pathname);
    const routeQuestionId = qMatch?.[1];
    const routeAnswerId = qMatch?.[2];
    const routeArticleId = pMatch?.[1];

    let question: ZhihuProbe["question"];
    let answers: NonNullable<ZhihuProbe["answers"]> = [];
    let article: ZhihuProbe["article"];
    let answersTruncated = false;
    let scriptTruncated = false;

    const parseEntities = (entities: Record<string, unknown>): void => {
      const questionsMap = asRec(entities.questions);
      if (questionsMap) {
        const picked = routeQuestionId ? asRec(questionsMap[routeQuestionId]) : Object.values(questionsMap).map(asRec).find((q): q is Record<string, unknown> => q !== null) ?? null;
        if (picked) {
          const title = asStr(picked.title).trim();
          const detailHtml = asStr(picked.detail).slice(0, 40_000);
          const excerpt = asStr(picked.excerpt).slice(0, 4_000);
          const answerCount = asNum(picked.answerCount);
          if (title || detailHtml || excerpt) {
            question = {
              ...(idStr(picked.id) ? { id: idStr(picked.id) } : {}),
              ...(title ? { title: title.slice(0, 400) } : {}),
              ...(detailHtml ? { detailHtml } : {}),
              ...(excerpt ? { excerpt } : {}),
              ...(answerCount !== undefined ? { answerCount } : {}),
            };
          }
        }
      }

      const articlesMap = asRec(entities.articles);
      if (articlesMap) {
        const picked = routeArticleId ? asRec(articlesMap[routeArticleId]) : Object.values(articlesMap).map(asRec).find((a): a is Record<string, unknown> => a !== null) ?? null;
        if (picked) {
          const title = asStr(picked.title).trim();
          const authorRec = asRec(picked.author);
          const authorName = asStr(authorRec?.name).trim();
          const contentHtml = asStr(picked.content).slice(0, MAX_ARTICLE_HTML);
          const excerpt = asStr(picked.excerpt).slice(0, 4_000);
          const voteupCount = asNum(picked.voteupCount);
          const created = asNum(picked.created);
          const updated = asNum(picked.updated);
          if (title || contentHtml || excerpt) {
            article = {
              ...(idStr(picked.id) ? { id: idStr(picked.id) } : {}),
              ...(title ? { title: title.slice(0, 400) } : {}),
              ...(authorName ? { authorName: authorName.slice(0, 120) } : {}),
              ...(voteupCount !== undefined ? { voteupCount } : {}),
              ...(created !== undefined ? { created } : {}),
              ...(updated !== undefined ? { updated } : {}),
              ...(contentHtml ? { contentHtml } : {}),
              ...(excerpt ? { excerpt } : {}),
            };
          }
        }
      }

      const answersMap = asRec(entities.answers);
      if (answersMap) {
        const rawAnswers = Object.values(answersMap)
          .map(asRec)
          .filter((a): a is Record<string, unknown> => a !== null)
          .filter(a => {
            if (!routeQuestionId) return true;
            const qRec = asRec(a.question);
            const qid = idStr(qRec?.id) ?? idStr(a.question) ?? idStr(a.questionId);
            return !qid || qid === routeQuestionId;
          });

        rawAnswers.sort((a, b) => {
          const aid = idStr(a.id);
          const bid = idStr(b.id);
          if (routeAnswerId && aid === routeAnswerId && bid !== routeAnswerId) return -1;
          if (routeAnswerId && bid === routeAnswerId && aid !== routeAnswerId) return 1;
          return (asNum(b.voteupCount) ?? 0) - (asNum(a.voteupCount) ?? 0);
        });

        let totalChars = 0;
        for (const a of rawAnswers) {
          if (answers.length >= MAX_ANSWERS) {
            answersTruncated = true;
            break;
          }
          const contentHtml = asStr(a.content).slice(0, MAX_ANSWER_HTML);
          const excerpt = asStr(a.excerpt).slice(0, 4_000);
          if (!contentHtml.trim() && !excerpt.trim()) continue;
          if (totalChars + contentHtml.length > MAX_TOTAL_HTML && answers.length > 0) {
            answersTruncated = true;
            break;
          }
          totalChars += contentHtml.length;
          const authorRec = asRec(a.author);
          const qRec = asRec(a.question);
          const authorName = asStr(authorRec?.name).trim();
          const voteupCount = asNum(a.voteupCount);
          const createdTime = asNum(a.createdTime);
          const updatedTime = asNum(a.updatedTime);
          const qid = idStr(qRec?.id) ?? idStr(a.question) ?? idStr(a.questionId);
          answers.push({
            ...(idStr(a.id) ? { id: idStr(a.id) } : {}),
            ...(qid ? { questionId: qid } : {}),
            ...(authorName ? { authorName: authorName.slice(0, 120) } : {}),
            ...(voteupCount !== undefined ? { voteupCount } : {}),
            ...(createdTime !== undefined ? { createdTime } : {}),
            ...(updatedTime !== undefined ? { updatedTime } : {}),
            ...(contentHtml ? { contentHtml } : {}),
            ...(excerpt ? { excerpt } : {}),
          });
        }
      }
    };

    const script = document.getElementById("js-initialData");
    const raw = script?.textContent ?? "";
    if (raw.length > MAX_SCRIPT_CHARS) {
      scriptTruncated = true;
    } else if (raw.length > 0) {
      try {
        const parsed = asRec(JSON.parse(raw));
        const initialState = asRec(parsed?.initialState);
        const entities = asRec(initialState?.entities);
        if (entities) parseEntities(entities);
      } catch {
      }
    }

    if (!article) {
      const postRich = document.querySelector(".Post-RichTextContainer .RichText, .Post-RichText");
      if (postRich && !inModal(postRich)) {
        const postTitle = cleanText(document.querySelector("h1.Post-Title")?.textContent);
        const postAuthor = cleanText(document.querySelector(".Post-Author .AuthorInfo-name, .Post-Author .UserLink-link")?.textContent);
        const contentHtml = postRich.innerHTML.slice(0, MAX_ARTICLE_HTML);
        if (contentHtml.trim()) {
          article = {
            ...(routeArticleId ? { id: routeArticleId } : {}),
            ...(postTitle ? { title: postTitle.slice(0, 400) } : {}),
            ...(postAuthor ? { authorName: postAuthor.slice(0, 120) } : {}),
            contentHtml,
          };
        }
      }
    }

    if (!question) {
      const qTitleEl = document.querySelector("h1.QuestionHeader-title");
      const qDetailEl = document.querySelector(".QuestionRichText .RichText");
      const title = qTitleEl && !inModal(qTitleEl) ? cleanText(qTitleEl.textContent) : "";
      const detailHtml = qDetailEl && !inModal(qDetailEl) ? qDetailEl.innerHTML.slice(0, 40_000) : "";
      if (title || detailHtml) {
        question = {
          ...(routeQuestionId ? { id: routeQuestionId } : {}),
          ...(title ? { title: title.slice(0, 400) } : {}),
          ...(detailHtml ? { detailHtml } : {}),
        };
      }
    }

    if (answers.length === 0) {
      const domItems = document.querySelectorAll(".AnswerItem, .QuestionAnswers-answers .List-item");
      const seenRich = new Set<Element>();
      let totalChars = 0;
      for (const item of domItems) {
        if (inModal(item)) continue;
        if (answers.length >= MAX_ANSWERS) {
          answersTruncated = true;
          break;
        }
        const rich = item.querySelector(".RichContent-inner .RichText, .RichText.ztext");
        if (!rich || seenRich.has(rich)) continue;
        seenRich.add(rich);
        const contentHtml = rich.innerHTML.slice(0, MAX_ANSWER_HTML);
        if (!contentHtml.trim()) continue;
        if (totalChars + contentHtml.length > MAX_TOTAL_HTML && answers.length > 0) {
          answersTruncated = true;
          break;
        }
        totalChars += contentHtml.length;
        const authorMeta = item.querySelector<HTMLMetaElement>('meta[itemprop="name"]');
        const authorName = cleanText(item.querySelector(".AuthorInfo-name")?.textContent) || cleanText(authorMeta?.content);
        const voteMeta = item.querySelector<HTMLMetaElement>('meta[itemprop="upvoteCount"]');
        const voteVal = voteMeta?.content ? Number(voteMeta.content) : NaN;
        answers.push({
          ...(routeQuestionId ? { questionId: routeQuestionId } : {}),
          ...(authorName ? { authorName: authorName.slice(0, 120) } : {}),
          ...(Number.isFinite(voteVal) ? { voteupCount: voteVal } : {}),
          contentHtml,
        });
      }
    }

    if (!question && !article && answers.length === 0) return null;
    return {
      ...(question ? { question } : {}),
      ...(answers.length ? { answers } : {}),
      ...(article ? { article } : {}),
      ...(answersTruncated ? { answersTruncated: true } : {}),
      ...(scriptTruncated ? { scriptTruncated: true } : {}),
    };
  } catch {
    return null;
  }
}

export function probeArxivPage(): {
  kind: "abs" | "html";
  title?: string;
  authors?: string[];
  dateline?: string;
  subjects?: string;
  comments?: string;
  abstractText?: string;
  abstractHtml?: string;
  documentHtml?: string;
  truncated?: boolean;
  pdfHref?: string;
  htmlHref?: string;
} | null {
  try {
    const MAX_HTML = 350_000;
    const cleanText = (raw: string | null | undefined): string =>
      (raw ?? "").replace(/\s+/g, " ").trim();

    const cleanWithoutDescriptor = (el: Element | null): string => {
      if (!el) return "";
      const clone = el.cloneNode(true) as Element;
      for (const desc of clone.querySelectorAll(".descriptor")) desc.remove();
      return cleanText(clone.textContent);
    };

    const docRoot =
      document.querySelector("article.ltx_document") ??
      document.querySelector(".ltx_page_main article") ??
      (location.pathname.startsWith("/html/") ? document.querySelector(".ltx_page_main") : null);

    if (docRoot) {
      const title = cleanText(docRoot.querySelector("h1.ltx_title_document, h1.ltx_title")?.textContent) || undefined;
      const authorEls = Array.from(docRoot.querySelectorAll(".ltx_personname"));
      const authors = authorEls.length
        ? authorEls.map(el => cleanText(el.textContent)).filter(Boolean)
        : [cleanText(docRoot.querySelector(".ltx_authors")?.textContent)].filter(Boolean);
      const abstractEl = docRoot.querySelector(".ltx_abstract");
      const abstractHtml = abstractEl ? abstractEl.innerHTML.slice(0, 30_000) : undefined;

      const clone = docRoot.cloneNode(true) as HTMLElement;
      for (const junk of clone.querySelectorAll(
        "nav, .ltx_page_navbar, .ltx_TOC, .ltx_page_header, .ltx_page_footer, .package-alerts, .ar5iv-footer, .ltx_title_document, .ltx_authors, .ltx_abstract, script, style, noscript",
      )) {
        junk.remove();
      }
      const rawHtml = clone.innerHTML;
      const truncated = rawHtml.length > MAX_HTML;
      const documentHtml = rawHtml.slice(0, MAX_HTML);
      const pdfLink = document.querySelector<HTMLAnchorElement>('a.download-pdf, a[href*="/pdf/"]');
      if (!title && !abstractHtml && !documentHtml.trim()) return null;
      return {
        kind: "html",
        ...(title ? { title: title.slice(0, 400) } : {}),
        ...(authors.length ? { authors } : {}),
        ...(abstractHtml ? { abstractHtml } : {}),
        ...(documentHtml.trim() ? { documentHtml } : {}),
        ...(truncated ? { truncated: true } : {}),
        ...(pdfLink?.href ? { pdfHref: pdfLink.href } : {}),
        htmlHref: location.href,
      };
    }

    const title = cleanWithoutDescriptor(document.querySelector("h1.title")) || undefined;
    const authorLinks = Array.from(document.querySelectorAll(".authors a")).map(el => cleanText(el.textContent)).filter(Boolean);
    const authors = authorLinks.length
      ? authorLinks
      : [cleanWithoutDescriptor(document.querySelector(".authors"))].filter(Boolean);
    const dateline = cleanText(document.querySelector(".dateline")?.textContent) || undefined;
    const subjects = cleanText(document.querySelector("td.tablecell.subjects")?.textContent) || undefined;
    const comments = cleanText(document.querySelector("td.tablecell.comments")?.textContent) || undefined;
    const abstractText = cleanWithoutDescriptor(document.querySelector("blockquote.abstract")) || undefined;
    const pdfLink = document.querySelector<HTMLAnchorElement>('a.download-pdf, a[href*="/pdf/"]');
    const htmlLink = document.querySelector<HTMLAnchorElement>('a#latexml-download-link, a[href*="/html/"]');

    if (!title && !abstractText) return null;
    return {
      kind: "abs",
      ...(title ? { title: title.slice(0, 400) } : {}),
      ...(authors.length ? { authors } : {}),
      ...(dateline ? { dateline: dateline.slice(0, 200) } : {}),
      ...(subjects ? { subjects: subjects.slice(0, 300) } : {}),
      ...(comments ? { comments: comments.slice(0, 600) } : {}),
      ...(abstractText ? { abstractText: abstractText.slice(0, 20_000) } : {}),
      ...(pdfLink?.href ? { pdfHref: pdfLink.href } : {}),
      ...(htmlLink?.href ? { htmlHref: htmlLink.href } : {}),
    };
  } catch {
    return null;
  }
}
