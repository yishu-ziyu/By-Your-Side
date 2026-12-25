import { highlightCodeTokens } from "../../../shared/code-highlight.js";

interface HighlightRequest {
  key: string;
  code: string;
  lang: string;
}

self.onmessage = (event: MessageEvent<HighlightRequest>) => {
  const { key, code, lang } = event.data;

  self.postMessage({ key, code, lang, html: highlightCodeTokens(code, lang) });
};
