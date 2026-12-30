const SECRET_KEY = /^(?:password|passwd|pwd|secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|set-cookie)$/i;

const SENSITIVE_TARGET = /password|passwd|pwd|secret|token|api[_-]?key|密码|口令/i;

// WHY: 栏名里的两个词可能连写、隔着符号或被驼峰拆开，写成连着的一种会漏掉其余几种。
// SAFETY: 记录类按原始栏名匹配，one-time 这个写法只对说钱的放开；页面读取会先把连字符换成空格，只有后面几个词内跟着验证码、密钥一类字样才当秘密。
export const SENSITIVE_FIELD_NAME = /pass[ _-]?(?:word|code|wd)|pwd|credential|(?<![a-z])(?:otp|pin|ssn|csc)(?![a-z])|\bcc-|(?<![a-z])(?:cc[ _]?(?:num|csc|exp|no(?![a-z])|card)|one-time(?![^a-z0-9]*(?:[a-z]+[^a-z0-9]+){0,2}?(?:donation|donate|contribution|gift|payment|price|pricing|amount|purchase|charge|deposit|total|cost|fees?(?![a-z])))|one[ _-]?time(?=(?:[^a-z0-9]*[a-z0-9]+[^a-z0-9]+){0,3}?[^a-z0-9]*(?:code|passw(?:or)?d|passcode|token|secret|recovery|login|verification|passphrase|(?:pass|pin|key|link)s?(?![a-z]))))|(?:verification|security|sms)[ _-]?code|(?:credit|debit)[ _-]?card|card[ _-]?number|验证码|校验码|动态码|密码|口令|cvv|cvc|卡号|安全码|身份证|银行卡/i; // WHY: hardcode-ok 网页栏名里的固定写法，只用来决定遮不遮。

// WHY: 上面的词不认字母紧挨着的情况，"userPin" 要按驼峰拆开后才认得出。
export const isSensitiveFieldName = (name: string): boolean =>
  SENSITIVE_FIELD_NAME.test(name) || SENSITIVE_FIELD_NAME.test(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2"));

// WHY: 只认前缀或结构一看就是密钥的写法；长的字母数字串多半是单号、证件号、用户名，凭长相猜会遮掉要人核对的内容。
export const SECRET_VALUE_FORMAT = /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g;

const MAX_TEXT = 64_000;
export const GOAL_CHECK_FORMAT_SUFFIX = "\n\nYour previous reply could not be used. Reply with ONLY the JSON object described above: no other text, no markdown fences, no questions.";
const GOAL_CHECK_PRIVATE_KEYS = new Set(["input", "replayInput", "modelReply", "verdict", "hostFacts", "remaining", "correction", "finding", "evidence", "items", "verificationTargets", "pageRead", "pageMovedTo"]);
const IGNORED_TRACE_KEYS = new Set(["partialArgs", "__proto__"]);

const URL_SECRET_PARAM_RE = /([?#&;](?:password|passwd|pwd|secret|token|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|apikey|auth[_-]?token|session[_-]?token|key|sig|signature|x-amz-signature|x-amz-security-token)=)([^&#;\s"'<>]*)/gi;

export function cleanCredentials(text: string): string {
  return text
    .replace(/data:image\/[^;,\s]+;base64,[A-Za-z0-9+/=]+/g, "[image omitted]")
    .replace(/\bBearer\s+[^\s"'<>]+/gi, "Bearer [redacted]")
    .replace(URL_SECRET_PARAM_RE, "$1[redacted]")
    .replace(/((?:password|passwd|pwd|secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|密码|口令)["']?\s*[:=：]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}]+)/gi, "$1[redacted]")
    .replace(SECRET_VALUE_FORMAT, "[redacted]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@");
}

function cleanText(text: string, full: boolean): string {
  return cleanCredentials(full ? text.replace(/(now contains:? )«(?:[\s\S]*»|[\s\S]*$)/g, "$1«[redacted]»") : text);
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
  const max = limits ? { text: rootHasGoalCheck ? 512_000 : MAX_TEXT, depth: 12, entries: 256, key: 256 } : { text: Infinity, depth: Infinity, entries: Infinity, key: Infinity };

  function visit(value: unknown, depth = 0, redactInput = false, inReadback = false): unknown {
    if (--budget.nodes < 0 || budget.chars <= 0) return "[truncated: shared budget]";

    if (depth > max.depth) return "[truncated: depth limit]";

    if (typeof value === "string") {
      const count = Math.min(value.length, max.text, budget.chars);
      budget.chars -= count;
      const text = cleanText(value.slice(0, count), full);

      return count < value.length ? { text, truncated: true, originalChars: value.length } : text;
    }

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

    if (!value || typeof value !== "object") return value;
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

    const target = object.target ?? object.selector;
    const sensitive = typeof target === "string" && SENSITIVE_TARGET.test(target.slice(0, 1024));
    const inputTool = full && /^(fill|type_text|browser_run)$/.test(String(object.toolName ?? object.name ?? ""));
    const result: Record<string, unknown> = Object.create(null);
    let count = 0;

    for (const key in object) {
      if (!Object.hasOwn(object, key) || IGNORED_TRACE_KEYS.has(key)) continue;

      if (count++ >= max.entries || budget.nodes <= 0 || budget.chars <= 0) {
        result.traceTruncation = { truncated: true, reason: "shared budget or object entry limit" };
        break;
      }

      const safeKey = cleanText(key.slice(0, Math.min(max.key, budget.chars)), full);
      budget.chars -= safeKey.length;
      const stored = object[key];
      if (!full && goalCheck && key === "input" && typeof stored === "string") {
        try {
          const retried = stored.endsWith(GOAL_CHECK_FORMAT_SUFFIX);
          const parsed: unknown = JSON.parse(retried ? stored.slice(0, -GOAL_CHECK_FORMAT_SUFFIX.length) : stored);
          result[safeKey] = JSON.stringify(visit(parsed, depth + 1)) + (retried ? GOAL_CHECK_FORMAT_SUFFIX : "");
        } catch {
          result[safeKey] = visit(stored, depth + 1);
        }
      } else {
        result[safeKey] = (full && goalCheck && GOAL_CHECK_PRIVATE_KEYS.has(key)) || SECRET_KEY.test(key) || key === "signature" ||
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
