import { isRetryableAssistantError, type AssistantMessage } from "@earendil-works/pi-ai";
import { isProviderBusyError, isQuotaError } from "./user-facing.js";
import { isPermanentModelError, permanentModelErrorKind, type PermanentModelErrorKind } from "./permanent-model-error.js";

export { isPermanentModelError, permanentModelErrorKind, type PermanentModelErrorKind };

type Completion = { stopReason: string; errorMessage?: string };

const TRANSIENT_UPSTREAM_RE = /\bupstream_error\b|upstream model service failed|failed to fetch|runaway tool call/i;

export function isTransientModelError(message: AssistantMessage): boolean {
  if (isQuotaError(message.errorMessage) || isPermanentModelError(message.errorMessage)) return false;

  return isRetryableAssistantError(message) || (message.stopReason === "error" && (isProviderBusyError(message.errorMessage) || TRANSIENT_UPSTREAM_RE.test(message.errorMessage ?? "")));
}

export async function retryWhenBusy<T extends Completion>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  let result = await run();

  for (const delayMs of [1_500, 3_000]) {
    if (result.stopReason !== "error" || !isProviderBusyError(result.errorMessage) || signal?.aborted) return result;
    await new Promise<void>((done) => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        done();
      };
      const timer = setTimeout(finish, delayMs);
      signal?.addEventListener("abort", finish, { once: true });
    });

    if (signal?.aborted) return result;
    result = await run();
  }

  return result;
}
