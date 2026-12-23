import type { RenderImageRequest, RenderImageResult } from "@sideagent/agent/browser-core";
import {
  buildForeignObjectSvg,
  bytesToBase64,
  FORBIDDEN_ATTRS,
  FORBIDDEN_ELEMENTS,
  isSafeAssetUrl,
  isSafeXmlAttrName,
  isStandaloneSvg,
  MAX_RENDER_SOURCE_CHARS,
  parseSvgIntrinsicSize,
  resolveRenderSize,
  sanitizeCssText,
  URL_ATTRS,
  type ResolvedRenderSize,
} from "./render-image-core.js";

const RENDER_TIMEOUT_MS = 10_000;
const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

function sanitizeNodeTree(root: Element, disallowForeignObject: boolean): void {
  const walk = (element: Element): void => {
    for (const child of [...element.childNodes]) {
      if (child.nodeType === Node.COMMENT_NODE) {
        child.remove();
        continue;
      }

      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      const tag = el.localName.toLowerCase();

      if (FORBIDDEN_ELEMENTS.has(tag) || (disallowForeignObject && tag === "foreignobject")) {
        el.remove();
        continue;
      }

      for (const attr of [...el.attributes]) {
        const lower = attr.name.toLowerCase();

        if (lower.startsWith("on") || FORBIDDEN_ATTRS.has(lower) || !isSafeXmlAttrName(attr.name)) {
          el.removeAttribute(attr.name);
          continue;
        }

        if (lower === "style") {
          el.setAttribute(attr.name, sanitizeCssText(attr.value));
          continue;
        }

        if (URL_ATTRS.has(lower) && !isSafeAssetUrl(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }

      if (tag === "style") {
        el.textContent = sanitizeCssText(el.textContent ?? "");
        continue;
      }

      walk(el);
    }
  };

  for (const attr of [...root.attributes]) {
    const lower = attr.name.toLowerCase();

    if (lower.startsWith("on") || FORBIDDEN_ATTRS.has(lower) || !isSafeXmlAttrName(attr.name)) {
      root.removeAttribute(attr.name);
    } else if (lower === "style") {
      root.setAttribute(attr.name, sanitizeCssText(attr.value));
    }
  }
  walk(root);
}

function prepareSvgDocument(request: RenderImageRequest): { svg: string; size: ResolvedRenderSize } {
  const content = request.content.trim();

  if (!content) throw new Error("渲染内容为空，请提供 HTML 或 SVG 代码。");
  if (content.length > MAX_RENDER_SOURCE_CHARS) {
    throw new Error(`渲染源码过大（${content.length} 字符，上限 ${MAX_RENDER_SOURCE_CHARS}），请精简内容。`);
  }

  const parser = new DOMParser();
  const serializer = new XMLSerializer();

  if (isStandaloneSvg(content)) {
    const doc = parser.parseFromString(content, "image/svg+xml");
    const parseError = doc.querySelector("parsererror");

    if (parseError) {
      throw new Error(`SVG 解析失败：${(parseError.textContent ?? "XML 格式有误").trim().slice(0, 200)}。请检查标签闭合或将 & 转义为 &amp;。`);
    }
    const svgEl = doc.documentElement;

    if (!svgEl || svgEl.localName.toLowerCase() !== "svg") {
      throw new Error("SVG 缺少根节点 <svg>。");
    }
    sanitizeNodeTree(svgEl, false);
    const intrinsic = parseSvgIntrinsicSize({
      width: svgEl.getAttribute("width"),
      height: svgEl.getAttribute("height"),
      viewBox: svgEl.getAttribute("viewBox"),
    });
    const size = resolveRenderSize({
      width: request.width,
      height: request.height,
      scale: request.scale,
      fallbackWidth: intrinsic.width,
      fallbackHeight: intrinsic.height,
    });
    svgEl.setAttribute("xmlns", SVG_NS);
    svgEl.setAttribute("width", String(size.width));
    svgEl.setAttribute("height", String(size.height));
    if (!svgEl.getAttribute("viewBox")) {
      svgEl.setAttribute("viewBox", `0 0 ${intrinsic.width ?? size.width} ${intrinsic.height ?? size.height}`);
    }

    return { svg: serializer.serializeToString(svgEl), size };
  }

  const size = resolveRenderSize({ width: request.width, height: request.height, scale: request.scale });
  const doc = parser.parseFromString(content, "text/html");
  const htmlEl = doc.documentElement;
  sanitizeNodeTree(htmlEl, true);
  // WHY: :where() 权重为 0，既消掉默认 8px 边距、锁定画布尺寸，又不覆盖作者在 HTML 里写的 html/body 样式。
  const reset = doc.createElementNS(XHTML_NS, "style");
  reset.textContent = `:where(html,body){margin:0;padding:0;width:${size.width}px;height:${size.height}px;box-sizing:border-box;overflow:hidden;}`;
  const head = doc.head ?? htmlEl.insertBefore(doc.createElementNS(XHTML_NS, "head"), htmlEl.firstChild);
  head.prepend(reset);
  htmlEl.setAttribute("xmlns", XHTML_NS);

  return { svg: buildForeignObjectSvg(serializer.serializeToString(htmlEl), size.width, size.height), size };
}

async function loadSvgImage(svg: string): Promise<HTMLImageElement> {
  const blobUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  const img = new Image();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("图片渲染超时，请精简复杂滤镜或图形后重试。")), RENDER_TIMEOUT_MS);
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("浏览器未能解析渲染源码，请检查 HTML/SVG 结构。"));
      img.src = blobUrl;
    });
    if (typeof img.decode === "function") await img.decode().catch(() => {});

    return img;
  } finally {
    if (timer) clearTimeout(timer);
    URL.revokeObjectURL(blobUrl);
  }
}

async function rasterizeToPng(img: HTMLImageElement, outputWidth: number, outputHeight: number): Promise<Uint8Array> {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(outputWidth, outputHeight);
    const ctx = canvas.getContext("2d");

    if (!ctx) throw new Error("离屏画布上下文不可用。");
    ctx.drawImage(img, 0, 0, outputWidth, outputHeight);
    const blob = await canvas.convertToBlob({ type: "image/png" });

    return new Uint8Array(await blob.arrayBuffer());
  }
  const canvas = document.createElement("canvas");
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const ctx = canvas.getContext("2d");

  if (!ctx) throw new Error("画布上下文不可用。");
  ctx.drawImage(img, 0, 0, outputWidth, outputHeight);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(value => (value ? resolve(value) : reject(new Error("PNG 编码失败。"))), "image/png");
  });

  return new Uint8Array(await blob.arrayBuffer());
}

export async function renderMarkupToPng(request: RenderImageRequest): Promise<RenderImageResult> {
  const { svg, size } = prepareSvgDocument(request);
  const img = await loadSvgImage(svg);
  const bytes = await rasterizeToPng(img, size.outputWidth, size.outputHeight);

  if (bytes.byteLength === 0) throw new Error("渲染结果为空白，未保存图片。");

  return {
    base64: bytesToBase64(bytes),
    width: size.outputWidth,
    height: size.outputHeight,
    bytes: bytes.byteLength,
  };
}
