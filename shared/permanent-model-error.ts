import { classifyModelError, isProviderBusyError, isQuotaError } from "./user-facing.js";

export type PermanentModelErrorKind = "auth" | "missing";

const CONTENT_FILTER_RE = /new_sensitive|content[_ ]filter|content[_ ]policy|sensitive content/i;
const PERMANENT_AUTH_RE = /\b(?:401|403)\b|unauthori[sz]ed|forbidden|authentication[ _-]?(?:failed|error|required)|invalid[ _-]?(?:api[ _-]?key|token|credentials?)|incorrect api key|(?:no|missing)[ _-]?(?:api[ _-]?key|credentials?)|api[ _-]?key.{0,20}(?:invalid|expired|revoked|missing|required|not configured)|access[ _-]?denied|permission[ _-]?denied/i;
const PERMANENT_MISSING_RE = /\b404\b|model[ _-]?not[ _-]?found|does not exist|no such model|unknown model|not_found_error/i;

export function permanentModelErrorKind(errorMessage: string | undefined): PermanentModelErrorKind | null {
  if (!errorMessage || isProviderBusyError(errorMessage) || isQuotaError(errorMessage) || CONTENT_FILTER_RE.test(errorMessage)) return null;
  if (PERMANENT_AUTH_RE.test(errorMessage)) return "auth";
  if (PERMANENT_MISSING_RE.test(errorMessage)) return "missing";
  if (classifyModelError(errorMessage, undefined).kind === "auth") return "auth";
  return null;
}

export function isPermanentModelError(errorMessage: string | undefined): boolean {
  return permanentModelErrorKind(errorMessage) !== null;
}
