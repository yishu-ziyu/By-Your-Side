export type TabFileKind = "pdf" | "doc" | "sheet" | "slide" | "image" | "video" | "audio" | "archive" | "code";

const EXT_KIND: Readonly<Record<string, TabFileKind>> = {
  pdf: "pdf",
  doc: "doc", docx: "doc", rtf: "doc", pages: "doc", odt: "doc",
  xls: "sheet", xlsx: "sheet", csv: "sheet", tsv: "sheet", numbers: "sheet", ods: "sheet",
  ppt: "slide", pptx: "slide", key: "slide", odp: "slide",
  png: "image", jpg: "image", jpeg: "image", webp: "image", gif: "image", svg: "image", avif: "image", bmp: "image", heic: "image",
  mp4: "video", webm: "video", mov: "video", m4v: "video", mkv: "video", avi: "video",
  mp3: "audio", wav: "audio", m4a: "audio", ogg: "audio", flac: "audio", aac: "audio", opus: "audio",
  zip: "archive", tar: "archive", gz: "archive", tgz: "archive", rar: "archive", "7z": "archive", bz2: "archive", xz: "archive",
  json: "code", md: "code", markdown: "code", txt: "code", xml: "code", yaml: "code", yml: "code", toml: "code", log: "code",
  ts: "code", tsx: "code", js: "code", jsx: "code", py: "code", go: "code", rs: "code", java: "code", c: "code", cpp: "code", h: "code", css: "code", sql: "code", sh: "code",
};

const FILE_EXT_RE = /\.([a-z0-9]{1,8})$/i;
const PDF_SEGMENT_RE = /(?:^|\/)pdf\/[^/]+$/i;

// WHY: on these sites the last part of the address is a project's name, such as next.js, unless the address points into its files.
const PROJECT_HOSTS = /(?:^|\.)(?:github\.com|gitlab\.com|gitee\.com|bitbucket\.org|npmjs\.com)$/i; // WHY: hardcode-ok 代码托管站的地址结构，不猜用户意图
const IN_FILES = /\/(?:blob|raw|src|file)\//;

function extensionKind(name: string): TabFileKind | null {
  const clean = name.trim();
  const match = FILE_EXT_RE.exec(clean);

  return match ? EXT_KIND[match[1]!.toLowerCase()] ?? null : null;
}

export function tabFileKind(url: string, title?: string): TabFileKind | null {
  try {
    const parsed = new URL(url);
    const segment = decodeURIComponent(parsed.pathname.split("/").pop() ?? "");
    const named = extensionKind(segment);
    const fromPath = named === "code" && PROJECT_HOSTS.test(parsed.hostname) && !IN_FILES.test(parsed.pathname) ? null : named;

    if (fromPath) return fromPath;
    if (PDF_SEGMENT_RE.test(parsed.pathname)) return "pdf";
  } catch {
    const fromRaw = extensionKind(url);

    if (fromRaw) return fromRaw;
  }

  const fromTitle = title ? extensionKind(title) : null;

  return fromTitle === "code" ? null : fromTitle;
}
