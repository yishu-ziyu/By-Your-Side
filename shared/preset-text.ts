export function parsePresetText<Id extends string>(
  value: unknown, presets: readonly { id: Id }[], maxLength: number,
): { id: Id } | { id: "custom"; text: string } | undefined {
  if (!value || typeof value !== "object" || !("id" in value)) return;
  const preset = presets.find(item => item.id === value.id);
  if (preset) return { id: preset.id };
  if (value.id !== "custom" || !("text" in value) || typeof value.text !== "string") return;
  const text = value.text.trim();
  if (text && text.length <= maxLength) return { id: "custom", text };
}
