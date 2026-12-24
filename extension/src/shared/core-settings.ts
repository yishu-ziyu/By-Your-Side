import { isMiniAppsOn, MINI_APPS_KEY } from "./mini-apps.js";
import { CONTINUATION_KEY, PROGRAM_OBSERVATION_KEY } from '../../../shared/task-continuation.js';
import { HARNESS_FLAGS_KEY, receiveHarnessFlags } from "../../../shared/harness-flags.js";
import { SELF_USE_KEY, selfUseActive } from "./self-use.js";
import { PLUGINS_KEY } from "../../../shared/plugins.js";
import { parseTranslationStyle, TRANSLATION_STYLE_KEY, translationStyleText } from "../../../shared/translation-style.js";

export const OPEN_THREADS_KEY = "sideagent_open_threads";

export const CORE_SETTING_KEYS = [SELF_USE_KEY, MINI_APPS_KEY, TRANSLATION_STYLE_KEY, PLUGINS_KEY, CONTINUATION_KEY, PROGRAM_OBSERVATION_KEY, HARNESS_FLAGS_KEY];

let pushed: Record<string, unknown> = {};

export function receiveCoreSettings(values: unknown): void {
  pushed = values && typeof values === "object" ? { ...values } : {};
  receiveHarnessFlags(pushed[HARNESS_FLAGS_KEY]);
}

export const pushedSelfUse = (): boolean => selfUseActive(pushed[SELF_USE_KEY]);
export const pushedContinuation = (): boolean => pushed[CONTINUATION_KEY] === true;

export const pushedMiniApps = (): boolean => isMiniAppsOn(pushed[MINI_APPS_KEY]);

export const pushedPlugins = (): unknown => pushed[PLUGINS_KEY];

export const pushedTranslationStyle = (): string => translationStyleText(parseTranslationStyle(pushed[TRANSLATION_STYLE_KEY]));
