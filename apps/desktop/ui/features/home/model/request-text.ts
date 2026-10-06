/** The request text handed from Home to a Plan-mode or Loop draft. */
export const MAX_REQUEST_BYTES = 16 * 1024;

export function composeRequestText(
  typed: string,
  pasted: readonly { text: string }[],
): { text: string; droppedPastedText: boolean } {
  const bodies = pasted.map((item) => item.text.trim()).filter((text) => text.length > 0);
  if (bodies.length === 0) return { text: typed, droppedPastedText: false };
  const combined = [typed.trim(), ...bodies].filter(Boolean).join('\n\n');
  if (new TextEncoder().encode(combined).length <= MAX_REQUEST_BYTES) {
    return { text: combined, droppedPastedText: false };
  }
  return { text: typed, droppedPastedText: true };
}
