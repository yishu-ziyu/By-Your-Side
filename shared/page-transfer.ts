import { cleanCredentials, SENSITIVE_FIELD_NAME } from "./trace-sanitize.js";
import { redactCredentialText } from "./untrusted.js";

const MASK = "[redacted]";
const sensitiveCode = /(?:验证码|校验码|动态码|一次性密码|安全码|one[- ]time (?:pass)?code|verification code|\bOTP\b)[\s:：是为-]*\d{3,10}\b/i; // WHY: hardcode-ok Mark labelled short codes, not ordinary order numbers.
const sensitiveNumber = /(?:银行卡号?|卡号|身份证号?|护照号?|信用卡号?|card number|passport|SSN)[\s:：是为-]*[\dA-Z][\dA-Z -]{5,}/i; // WHY: hardcode-ok A labelled account or document number must not be copied across sites.

function mask(value: string): string {
  if (sensitiveCode.test(value) || sensitiveNumber.test(value)) return MASK;
  const clean = cleanCredentials(value);
  if (clean !== value) return clean;
  // WHY: hardcode-ok Standard timestamps and labelled uppercase order and parcel numbers contain long mixed alphanumeric runs.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[-+]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))) return value;
  const number = /^(?:订单(?:编号|号)|物流(?:编号|单号)|运单号|tracking(?: number)?|order(?: number| id)?)[\s:：#]+([A-Z0-9-]{8,32})$/i.exec(value)?.[1]; // WHY: hardcode-ok Only a complete labelled business number is exempt from the broad logging heuristic.
  if (number && number.toUpperCase() === number && number.replace(/\D/g,"").length >= 8) return value;
  const protectedText = redactCredentialText(value);
  return protectedText === value.replace(/\n{3,}/g, "\n\n") ? value : protectedText;
}

export function assertTransferable(value: string) {
  if (value.includes(MASK) || mask(value) !== value) throw Error("来源包含敏感信息，没有跨页填写。请自行输入。");
}

export function protectedResult(key: string, value: unknown): unknown {
  if (key && /^(?:password|passwd|pwd|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|token|api[_-]?key|authorization|cookie|set-cookie)$/i.test(key)) return MASK;
  if (key && (typeof value === "string" || typeof value === "number") && SENSITIVE_FIELD_NAME.test(key)) return MASK;
  if (/^(?:order(?:Id|Number)|tracking(?:Id|Number))$/i.test(key) && typeof value === "string" &&
      /^[A-Z0-9-]{8,32}$/.test(value) && value.replace(/\D/g,"").length >= 8 && cleanCredentials(value) === value) return value;
  return typeof value === "string" ? mask(value) : value;
}
