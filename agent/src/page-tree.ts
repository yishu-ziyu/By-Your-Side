import { harnessFlag } from "../../shared/harness-flags.js";

const REPEATED_TEXT_MIN = 40;
const TEXT_LINE = /^\s*(?:\[ref=\d+\] )?text: (.*)$/;

const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

export function withoutRepeatedText(tree: string, mainText: string): string {
  const main = flat(mainText);

  return tree.split("\n").filter(line => {
    const said = flat(TEXT_LINE.exec(line)?.[1] ?? "").replace(/\.\.\.$/, "");

    // WHY: short text is usually a label or value the model points at by ref, so it stays even when the main text has it.
    return said.length < REPEATED_TEXT_MIN || said.includes(" full=") || !main.includes(said);
  }).join("\n");
}

export function treeBesideText(tree: string, mainText: string, clip: (value: string) => string): string {
  if (!mainText) return clip(tree);

  return harnessFlag("treeWithoutRepeats")
    ? `[Accessibility tree of the same page, with element refs. Long text already in the main text above is left out.]\n${clip(withoutRepeatedText(tree, mainText))}`
    : `[Accessibility tree of the same page, with element refs]\n${clip(tree)}`;
}
