export interface CursorFormField {
  fieldId: string;
  label: string;
  kind: "text" | "select" | "checkbox";
  currentValue: string;
  options?: string[];
}

export interface CursorPrivacyDecision {
  blocked: boolean;
  reason?: string;
  code?: "password_input" | "secret_text" | "sensitive_host" | "sensitive_path";
}

const DOC_ALLOW_HOSTS = /^(?:docs\.|developer\.|learn\.|api-docs\.|man7\.org|mdn\.|nextjs\.org|react\.dev|typescriptlang\.org|github\.com\/[^/]+\/[^/]+\/(?:blob|tree|pull|issues|wiki))/i;

const HARD_SENSITIVE_HOSTS = /(?:bank|icbc|cmbchina|(?<!pur)chase|paypal|alipay|dashboard\.stripe\.com|console\.aws|console\.cloud\.google|portal\.azure|console\.aliyun|vault\.|1password|bitwarden)/i; // WHY: hardcode-ok 网银和密钥站点名单，是隐私边界

const OFFICE_SENSITIVE_HOSTS = /(?:mail\.google|outlook\.live|mail\.qq|feishu\.cn|larksuite\.com|slack\.com|dingtalk\.com|notion\.so|docs\.google\.com)/i;

const HARD_SENSITIVE_PATHS = /\/(?:login|signin|checkout|payment|transfer|wallet|billing|iam\/keys|api-?keys?|secrets?)\b/i;

const OFFICE_SENSITIVE_PATHS = /\/(?:inbox|messages?|direct)\b/i;

const SECRET_TEXT_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{12,}|ghp_[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|6222[\d*\s]{10,})\b/;

export const hasSecretText = (text: string): boolean => SECRET_TEXT_RE.test(text);

export function evaluateCursorPrivacy(input: {
  url: string;
  hasPasswordInput: boolean;
  visibleTextSample: string;
  scopedByUser?: boolean;
}): CursorPrivacyDecision {
  if (input.hasPasswordInput) {
    return { blocked: true, code: "password_input", reason: "所选范围含密码输入框，默认不外发文字和截图。" };
  }

  if (SECRET_TEXT_RE.test(input.visibleTextSample)) {
    return { blocked: true, code: "secret_text", reason: "所选内容含密钥或卡号，默认不外发文字和截图。" };
  }

  const stripped = input.url.replace(/^https?:\/\//i, "");
  const host = stripped.split(/[/?#]/)[0]!;

  // WHY: 必须先于公开文档域名白名单检查高敏与办公主机，避免 docs.google.com 被 ^docs\. 误放行。
  if (HARD_SENSITIVE_HOSTS.test(host) || /^(?:[\w-]+\.)?stripe\.com\/dashboard/i.test(stripped)) {
    return { blocked: true, code: "sensitive_host", reason: "网银、支付或密钥站点默认不外发页面文字和截图。" };
  }

  if (!input.scopedByUser && OFFICE_SENSITIVE_HOSTS.test(host)) {
    return { blocked: true, code: "sensitive_host", reason: "敏感站点默认不外发页面文字和截图。" };
  }

  const isDocHost = DOC_ALLOW_HOSTS.test(stripped);

  if (!isDocHost) {
    try {
      const path = new URL(input.url).pathname;

      if (HARD_SENSITIVE_PATHS.test(path)) {
        return { blocked: true, code: "sensitive_path", reason: "当前登录或账单页默认不外发页面文字和截图。" };
      }

      if (!input.scopedByUser && OFFICE_SENSITIVE_PATHS.test(path)) {
        return { blocked: true, code: "sensitive_path", reason: "当前私信或收件页默认不外发整页内容。" };
      }
    } catch {
      return { blocked: true, code: "sensitive_path", reason: "页面地址无效，默认不外发页面文字和截图。" };
    }
  }

  return { blocked: false };
}
