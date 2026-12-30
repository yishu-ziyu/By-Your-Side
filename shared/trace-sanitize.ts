// WHY: these names decide what a local record (trace, voice diagnostic, task history) may keep. SENSITIVE_FIELD_NAME is separate: it decides which page fields may be read or filled.
const CREDENTIAL_NAME = /(?:^|-)(?:[a-z]*(?:password|passwd|pwd|token)(?:-(?:confirm|confirmation|value|v))?|passcode|passphrase|secret|jwt|otp|pin|cvv|cvc|auth|credentials?|authorization|cookies?|sessionid|(?:api|access|private|secret|auth|client|signing|encryption|subscription)-?key)$|(?:密码|口令|密钥|秘钥|令牌|验证码|校验码|动态码|安全码)$/; // WHY: hardcode-ok 这是记录里的字段名，不是猜用户意图。

const TYPED_CODE = /(?:password|passwd|pwd|passcode|pin|otp|密码|口令|验证码|校验码|动态码|安全码)$/i; // WHY: hardcode-ok 这是记录里的字段名，不是猜用户意图。

// WHY: a service can name its credential header anything, so only headers known to describe the exchange keep their value.
const PLAIN_HEADERS = new Set(["accept", "accept-language", "cache-control", "content-encoding", "content-language", "content-length", "content-type", "date", "last-modified", "origin", "range", "referer", "retry-after", "user-agent", "vary", "x-requested-with"]);

const SECRET_KEY = /^(?:password|passwd|pwd|secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|set-cookie)$/i;

const SENSITIVE_TARGET = /password|passwd|pwd|passcode|secret|token|api[_-]?key|密码|口令|验证码|校验码|动态码|安全码/i; // WHY: hardcode-ok 这是记录里的栏位名，不是猜用户意图。

// WHY: 栏名里的两个词可能连写、隔着符号或被驼峰拆开，写成连着的一种会漏掉其余几种。
// SAFETY: 记录类按原始栏名匹配，one-time 这个写法只对说钱的放开；页面读取会先把连字符换成空格，只有后面几个词内跟着验证码、密钥一类字样才当秘密。
export const SENSITIVE_FIELD_NAME = /pass[ _-]?(?:word|code|wd)|pwd|credential|(?<![a-z])(?:otp|pin|ssn|csc)(?![a-z])|\bcc-|(?<![a-z])(?:cc[ _]?(?:num|csc|exp|no(?![a-z])|card)|one-time(?![^a-z0-9]*(?:[a-z]+[^a-z0-9]+){0,2}?(?:donation|donate|contribution|gift|payment|price|pricing|amount|purchase|charge|deposit|total|cost|fees?(?![a-z])))|one[ _-]?time(?=(?:[^a-z0-9]*[a-z0-9]+[^a-z0-9]+){0,3}?[^a-z0-9]*(?:code|passw(?:or)?d|passcode|token|secret|recovery|login|verification|passphrase|(?:pass|pin|key|link)s?(?![a-z]))))|(?:verification|security|sms)[ _-]?code|(?:credit|debit)[ _-]?card|card[ _-]?number|验证码|校验码|动态码|密码|口令|cvv|cvc|卡号|安全码|身份证|银行卡/i; // WHY: hardcode-ok 网页栏名里的固定写法，只用来决定遮不遮。

// WHY: 上面的词不认字母紧挨着的情况，"userPin" 要按驼峰拆开后才认得出。
export const isSensitiveFieldName = (name: string): boolean =>
  SENSITIVE_FIELD_NAME.test(name) || SENSITIVE_FIELD_NAME.test(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2"));

// WHY: 只认前缀或结构一看就是密钥的写法；长的字母数字串多半是单号、证件号、用户名，凭长相猜会遮掉要人核对的内容。
export const SECRET_VALUE_FORMAT = /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g;

const MAX_TEXT = 64_000;
export const GOAL_CHECK_FORMAT_SUFFIX = "\n\nYour previous reply could not be used. Reply with ONLY the JSON object described above: no other text, no markdown fences, no questions.";
const GOAL_CHECK_PRIVATE_KEYS = new Set(["input", "replayInput", "modelReply", "verdict", "hostFacts", "remaining", "correction", "finding", "evidence", "items", "verificationTargets", "pageRead", "pageMovedTo"]);
const IGNORED_TRACE_KEYS = new Set(["partialArgs", "__proto__"]);

const URL_SECRET_PARAM_RE = /([?#&;](?:password|passwd|pwd|secret|token|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|apikey|auth[_-]?token|session[_-]?token|key|sig|signature|x-amz-signature|x-amz-security-token)=)([^&#;\s"'<>]*)/gi;

export function cleanCredentials(text: string): string {
  return text
    .replace(/data:image\/[^;,\s]{1,64};base64,[A-Za-z0-9+/=]+/g, "[image omitted]")
    .replace(/\bBearer\s+[^\s"'<>]+/gi, "Bearer [redacted]")
    .replace(URL_SECRET_PARAM_RE, "$1[redacted]")
    .replace(/((?:password|passwd|pwd|secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|密码|口令)["']?\s*[:=：]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}]+)/gi, "$1[redacted]")
    .replace(SECRET_VALUE_FORMAT, "[redacted]")
    .replace(/(https?:\/\/)[^\s/@]{1,256}?:[^\s/@]{1,1024}@/gi, "$1[redacted]@");
}

const STATED_SECRET = /(authorization|(?<![A-Za-z])(?:token|secret|verification code|pin)(?![A-Za-z])|密码|口令|验证码|校验码|动态码|安全码|密钥|秘钥|令牌|(?<![A-Za-z])(?:password|passwd|passcode|passphrase|otp|cvv|(?:api|access|private|secret|client)[ _-]?key)(?![A-Za-z]))((?:\\*["'])?(?:[^\S\r\n]*(?:应该是|应当是|就是|用的是|设为|设成|改成|改为|换成|是|为|is\b|[:：=]))*[^\S\r\n]*(?:\\*["'])?)(\d{2,4}(?:[ -]\d{2,4}){1,3}(?![\w-])|[A-Za-z0-9][\w!?@#$%^*+./~-]{3,}|[０-９]{4,}|[零一二三四五六七八九幺]{4,})(?!\s*[年月日])/giu; // WHY: hardcode-ok 这是记录里要隐去的说法，不是猜用户意图。

const VERSION_OR_DATE = /^(?:v?\d+(?:\.\d+)+|(?:19|20)\d{2}[-/.]\d{1,2}(?:[-/.]\d{1,2})?)$/i;

function looksSecret(label: string, value: string): boolean {
  if (VERSION_OR_DATE.test(value)) return false;

  if (/^(?:[\d -]+|[０-９]+|[零一二三四五六七八九幺]+)$/u.test(value)) return TYPED_CODE.test(label) || /^(?:cvv|verification code)$/i.test(label); // WHY: hardcode-ok 判断记录里的值像不像验证码，不是猜用户意图。

  return value.length >= 6 && /[A-Za-z]/.test(value) && /\d/.test(value);
}

// WHY: page text, transfers and task goals keep the narrower cleanCredentials: there "令牌：128000" or "API key: required" is ordinary content. A record may drop more, but only where the value itself looks like a secret, and only that one place.
export function cleanRecordText(text: string): string {
  return cleanCredentials(cleanStatedSecrets(text));
}

// WHY: task history is read again as prose, so only the secret itself goes; the sentence around it stays, also where a label is followed by plain words.
export function cleanHistoryText(text: string): string {
  return cleanStatedSecrets(text)
    .replace(/\bBearer\s+(?!\[redacted\])[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer [redacted]")
    .replace(SECRET_VALUE_FORMAT, "[redacted]")
    .replace(/(https?:\/\/)[^\s/@]{1,256}?:[^\s/@]{1,1024}@/gi, "$1[redacted]@")
    .replace(URL_SECRET_PARAM_RE, (whole, name: string, value: string) => !/^[?#&;]key=$/i.test(name) && looksSecret(name, value) ? `${name}[redacted]` : whole);
}

function cleanStatedSecrets(text: string): string {
  return text
    .replace(/\bDigest\s+(?:username|realm|nonce|uri|response|qop|nc|cnonce|opaque|algorithm)=(?:\\*"(?:[^"\r\n\\]|\\+(?![\\"])){0,4096}(?:\\*")?|[^\s,"'\\\p{Script=Han}，；。、（）]*)(?:\s*,\s*[\w*-]{1,64}=(?:\\*"(?:[^"\r\n\\]|\\+(?![\\"])){0,4096}(?:\\*")?|[^\s,"'\\\p{Script=Han}，；。、（）]*))*/giu, "Digest [redacted]")
    .replace(/(authorization[^\S\r\n]*[:=：][^\S\r\n]*)(?:basic|bearer|digest|negotiate|ntlm|hawk|oauth|token|api-?key|hmac[\w-]{0,32}|aws4-[\w-]{1,32})[^\S\r\n]+(?![^\s"'<>\\]{1,256}[:：](?:\s|$))[^\s"'<>\\\p{Script=Han}，；。、（）]+(?:(?<==)\\*["'](?=[^\s"'\\,;)}\]])[^"'\s\p{Script=Han}，；。、（）]{1,4096}["']?)?/giu, "$1[redacted]")
    // WHY: after an unknown first word, the next one belongs to it only when it does not itself name a value; otherwise it is another field on the same line.
    .replace(/(authorization[^\S\r\n]*[:=：][^\S\r\n]*)[a-z][\w-]*[^\S\r\n]+[^\s"'<>\\:：=\p{Script=Han}，；。、（）]+={0,2}(?![^\s"'<>\\,;)}\]\p{Script=Han}，；。、（）])(?![^\S\r\n]*[:：=])/giu, "$1[redacted]")
    // WHY: a cookie line is a list; it ends where the next words are no longer one of its items, so the sentence after it stays.
    .replace(/(\bcookie[^\S\r\n]*[:=：][^\S\r\n]*)[^\s=:;,"'\\\p{Script=Han}，；。、（）]+=[^\s;"'\\\p{Script=Han}，；。、（）]*(?:;[^\S\r\n]*(?:httponly|secure|partitioned|expires=[^;"'\\\r\n\p{Script=Han}，；。、（）]{0,40}|[^\s=:;,"'\\\p{Script=Han}，；。、（）]+=[^\s;"'\\\p{Script=Han}，；。、（）]*|[^\s=:;,"'\\\p{Script=Han}，；。、（）]+(?=;)))*/giu, "$1[redacted]")
    .replace(/((?:password|passwd|pwd|secret|token|api[_-]?key)\\+["']\s*:\s*\\+["'])[^"'\\]+/gi, "$1[redacted]")
    .replace(STATED_SECRET, (whole, label: string, link: string, value: string) => looksSecret(label, value) ? `${label}${link}[redacted]` : whole);
}

function credentialWords(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[\s_.]+/g, "-").replace(/\d+$/, "").toLowerCase();
}

function holdsCredential(key: string, value: unknown): boolean {
  if (SECRET_KEY.test(key) || key === "signature") return true;

  if (value === null || typeof value === "boolean" || !CREDENTIAL_NAME.test(credentialWords(key))) return false;

  return (typeof value !== "number" && !exactJson.isRawJSON?.(value)) || TYPED_CODE.test(credentialWords(key));
}

function describesCredential(object: Record<string, unknown>): boolean {
  const target = object.target ?? object.selector;
  const name = object.name ?? object.label ?? object.key ?? object.field;

  if (typeof target === "string" && SENSITIVE_TARGET.test(target.slice(0, 1024))) return true;

  return typeof name === "string" && holdsCredential(name, "");
}

function cleanText(text: string, full: boolean, record: boolean): string {
  const shown = full ? text.replace(/(now contains:? )«(?:[\s\S]*»|[\s\S]*$)/g, "$1«[redacted]»") : text;

  return record ? cleanRecordText(shown) : cleanCredentials(shown);
}

interface ExactJson { rawJSON(text: string): object; isRawJSON(value: unknown): boolean }

const exactJson = JSON as unknown as Partial<ExactJson>;

// WHY: a long id read as a number loses its last digits; it is kept as written so that a record can still be matched to its source.
function exactNumber(_key: string, value: unknown, context?: { source?: string }): unknown {
  return typeof value === "number" && context?.source !== undefined && String(value) !== context.source && exactJson.rawJSON ? exactJson.rawJSON(context.source) : value;
}

function parsedRecord(text: string, layers = 0): { record: object; layers: number } | undefined {
  if (!/^\s*["[{]/.test(text) || !/headers|pass|secret|token|key|cookie|authoriz|密|令|码/i.test(text)) return undefined;

  try {
    const value: unknown = JSON.parse(text, exactNumber);

    return typeof value === "string" ? parsedRecord(value, layers + 1) : value && typeof value === "object" ? { record: value, layers } : undefined;
  } catch { return undefined; }
}

export function sanitizeTrace(value: unknown): unknown {
  return scrubTrace(value, true, true);
}

export function redactStoredTrace(value: unknown): unknown {
  return scrubTrace(value, true, false);
}

export function sanitizeTraceForStore(value: unknown): unknown {
  return scrubTrace(value, false, true);
}

export function redactDiagnosticJsonlLine(line: string): string {
  const trimmed = line.replace(/[\r\n]+$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return `${JSON.stringify(redactStoredTrace(trimmed))}\n`;
  }
  return `${JSON.stringify(redactStoredTrace(parsed))}\n`;
}

const NESTED_DEPTH_MAX = 200;

function nestedDeeperThan(value: object, max: number): boolean {
  let level: object[] = [value];

  for (let depth = 0; level.length; depth++) {
    if (depth > max) return true;
    level = level.flatMap(item => Object.values(item).filter((child): child is object => child !== null && typeof child === "object"));
  }

  return false;
}

function endOfQuoted(text: string, from: number, slashes: number): number {
  for (let at = text.indexOf('"', from); at !== -1; at = text.indexOf('"', at + 1)) {
    let before = 0;
    while (before <= slashes && text[at - 1 - before] === "\\") before += 1;

    if (before <= slashes) return at - before;
  }

  return text.length;
}

// WHY: a record that is too long or cut off cannot be read as one, but its field names still say which values have to go. It is gone through once, whatever its length.
function withoutNamedSecrets(text: string): string {
  if (!/^\s*["[{]/.test(text)) return text;
  let out = "";
  let from = 0;

  for (const match of text.matchAll(/(\\{0,15})"([^"\\\r\n]{1,64})\1"\s{0,64}:\s{0,64}(?:\1"|(-?\d[\d.]{0,64}))/g)) {
    const [whole, slashes, name, number] = match;

    if (match.index < from || !holdsCredential(name!, number === undefined ? "" : Number(number))) continue;
    const start = match.index + whole.length;
    // WHY: a number stands bare; what replaces it is text and needs its quotes, or the rest of the record can no longer be read.
    out += number === undefined ? `${text.slice(from, start)}[redacted]` : `${text.slice(from, start - number.length)}${slashes}"[redacted]${slashes}"`;
    from = number === undefined ? endOfQuoted(text, start, slashes!.length) : start;
  }

  return out + text.slice(from);
}

// WHY: a record often holds another record as text. It is rewritten only when something in it has to go; otherwise the text stays exactly as it was.
function withoutNestedSecrets(text: string, full: boolean): string {
  const parsed = text.length <= MAX_TEXT ? parsedRecord(text) : undefined;

  if (!parsed) return withoutNamedSecrets(text);

  if (nestedDeeperThan(parsed.record, NESTED_DEPTH_MAX)) return "[omitted: nested too deep to check]";
  let clean = JSON.stringify(scrubTrace(parsed.record, full, false));

  if (clean === JSON.stringify(parsed.record)) return text;

  // WHY: whoever reads the record unwraps it as many times as it was wrapped.
  for (let i = 0; i < parsed.layers; i++) clean = JSON.stringify(clean);

  return clean;
}

function isGoalCheckObject(obj: Record<string, unknown>): boolean {
  return obj.v === 1 && typeof obj.checkId === "string" && typeof obj.promptSha === "string";
}

function scrubTrace(value: unknown, full: boolean, limits: boolean): unknown {
  const rootObj = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  const nestedData = rootObj?.data && typeof rootObj.data === "object" && !Array.isArray(rootObj.data)
    ? (rootObj.data as Record<string, unknown>)
    : null;
  const rootHasGoalCheck = Boolean((rootObj && isGoalCheckObject(rootObj)) || (nestedData && isGoalCheckObject(nestedData)));
  const budget = limits ? { chars: rootHasGoalCheck ? 768_000 : 96_000, nodes: rootHasGoalCheck ? 4096 : 1024 } : { chars: Infinity, nodes: Infinity };
  // WHY: sanitizeTrace (both flags) also prepares task goals the assistant works from, so it keeps the narrower text rule.
  const record = !(full && limits);
  const max = limits ? { text: rootHasGoalCheck ? 512_000 : MAX_TEXT, depth: 12, entries: 256, key: 256 } : { text: Infinity, depth: Infinity, entries: Infinity, key: Infinity };

  function headerValue(name: string, value: unknown, depth: number): unknown {
    budget.nodes -= 1;
    budget.chars -= name.length;

    return PLAIN_HEADERS.has(name.trim().toLowerCase()) && typeof value === "string" ? visit(value, depth) : "[redacted]";
  }

  // WHY: table headers and page headers use the same word; an exchange header has a plain ASCII name and value.
  const isExchangeHeader = (name: unknown, value: unknown): name is string => typeof name === "string" && /^:?[\w-]+$/.test(name) && !(typeof value === "string" && /[^\t\x20-\x7e]/.test(value));

  function visitHeaders(key: string, value: unknown, depth: number): unknown {
    if (!/^(?:request|response|raw|extra)?[-_]?headers$/i.test(key) || !value) return undefined;

    if (typeof value === "string") {
      return /^:?[\w-]+:/m.test(value) ? value.slice(0, Math.min(max.text, budget.chars)).split(/\r?\n/).slice(0, max.entries).map(line => {
        const [, name, rest] = /^(:?[\w-]+):\s*(.*)$/.exec(line) ?? [];

        return name === undefined ? visit(line, depth) : `${name}: ${String(headerValue(name, rest, depth))}`;
      }).join("\n") : undefined;
    }

    if (typeof value !== "object") return undefined;

    if (Array.isArray(value)) return value.slice(0, max.entries).map(item => {
      if (Array.isArray(item)) return item.length === 2 && isExchangeHeader(item[0], item[1]) ? [item[0], headerValue(item[0], item[1], depth)] : visit(item, depth);

      if (!item || typeof item !== "object" || !("value" in item)) return visit(item, depth);
      const name = item.name ?? item.key;

      return isExchangeHeader(name, item.value) ? { ...visit(item, depth) as object, value: headerValue(name, item.value, depth) } : visit(item, depth);
    });

    if (!Object.entries(value).some(([name, item]) => isExchangeHeader(name, item))) return undefined;

    return Object.fromEntries(Object.entries(value).slice(0, Math.max(0, Math.min(max.entries, budget.nodes))).map(([name, item]) => [cleanText(name.slice(0, max.key), full, record), headerValue(name, item, depth)]));
  }

  function visitText(value: string, depth: number): unknown {
    const source = record ? withoutNestedSecrets(value, full) : value;
    const count = Math.min(source.length, max.text, budget.chars);
    budget.chars -= count;
    const text = cleanText(source.slice(0, count), full, record);

    return count < source.length ? { text, truncated: true, originalChars: value.length } : text;
  }

  function visit(value: unknown, depth = 0, redactInput = false, inReadback = false): unknown {
    if (--budget.nodes < 0 || budget.chars <= 0) return "[truncated: shared budget]";

    if (depth > max.depth) return "[truncated: depth limit]";

    if (typeof value === "string") return visitText(value, depth);

    if (value instanceof Error) return visit({ name: value.name, message: value.message }, depth + 1);

    if (Array.isArray(value)) {
      const items: unknown[] = [];
      let count = 0;

      while (count < value.length && count < max.entries && budget.nodes > 0 && budget.chars > 0) {
        items.push(visit(value[count++], depth + 1));
      }

      if (count < value.length) items.push({ truncated: true, omittedItems: value.length - count });

      return items;
    }

    if (!value || typeof value !== "object" || exactJson.isRawJSON?.(value)) return value;
    const object = value as Record<string, unknown>;
    const goalCheck = isGoalCheckObject(object);

    if (object.type === "image" || object.dataBase64 !== undefined || object.imageBase64 !== undefined) {
      const data = object.dataBase64 ?? object.imageBase64 ?? object.data;
      const meta: Record<string, unknown> = {};

      for (const key of ["width", "height", "pixelWidth", "pixelHeight", "cssWidth", "cssHeight", "devicePixelRatio", "tabId", "url", "title", "source", "capturedAt"]) {
        const v = object[key];

        if (typeof v === "number" && Number.isFinite(v)) meta[key] = v;
        else if (typeof v === "string" && v) meta[key] = visit(v, depth + 1);
      }

      const base64Chars = typeof data === "string" ? data.length : typeof object.base64Chars === "number" ? object.base64Chars : undefined;

      return { type: "image", mimeType: visit(object.mimeType ?? object.mediaType, depth + 1), base64Chars, omitted: true, ...meta };
    }

    const sensitive = describesCredential(object);
    const inputTool = full && /^(fill|type_text|browser_run)$/.test(String(object.toolName ?? object.name ?? ""));
    const result: Record<string, unknown> = Object.create(null);
    let count = 0;

    for (const key in object) {
      if (!Object.hasOwn(object, key) || IGNORED_TRACE_KEYS.has(key)) continue;

      if (count++ >= max.entries || budget.nodes <= 0 || budget.chars <= 0) {
        result.traceTruncation = { truncated: true, reason: "shared budget or object entry limit" };
        break;
      }

      const safeKey = cleanText(key.slice(0, Math.min(max.key, budget.chars)), full, record);
      budget.chars -= safeKey.length;
      const stored = object[key];
      const headers = visitHeaders(key, stored, depth + 1);

      if (headers) result[safeKey] = headers;
      else if (!full && goalCheck && key === "input" && typeof stored === "string") {
        try {
          const retried = stored.endsWith(GOAL_CHECK_FORMAT_SUFFIX);
          const parsed: unknown = JSON.parse(retried ? stored.slice(0, -GOAL_CHECK_FORMAT_SUFFIX.length) : stored);
          result[safeKey] = JSON.stringify(visit(parsed, depth + 1)) + (retried ? GOAL_CHECK_FORMAT_SUFFIX : "");
        } catch {
          result[safeKey] = visit(stored, depth + 1);
        }
      } else {
        result[safeKey] = (full && goalCheck && GOAL_CHECK_PRIVATE_KEYS.has(key)) || holdsCredential(key, stored) ||
          ((sensitive || redactInput) && /^(text|value|code)$/.test(key)) ||
          (full && inReadback && /^(requested|observed)$/.test(key))
          ? "[redacted]" : visit(stored, depth + 1, inputTool && /^(args|arguments|params)$/.test(key), key === "readback");
      }

      if (safeKey.length < key.length) result.traceTruncation = { truncated: true, reason: "key length limit" };
    }

    return result;
  }

  return visit(value);
}