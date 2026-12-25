export function fillInput(text: string): void {
  const input = document.querySelector<HTMLTextAreaElement>("#input");

  if (!input) return;
  input.value = [input.value.trim(), text].filter(Boolean).join("\n");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
}
