/** The objective handoff from Home to the recurring Goal definition form. */
export const MAX_OBJECTIVE_BYTES = 16 * 1024;

export function composeGoalObjective(
  typed: string,
  pasted: readonly { text: string }[],
): { objective: string; droppedPastedText: boolean } {
  const bodies = pasted.map((item) => item.text.trim()).filter((text) => text.length > 0);
  if (bodies.length === 0) return { objective: typed, droppedPastedText: false };
  const combined = [typed.trim(), ...bodies].filter(Boolean).join('\n\n');
  if (new TextEncoder().encode(combined).length <= MAX_OBJECTIVE_BYTES) {
    return { objective: combined, droppedPastedText: false };
  }
  return { objective: typed, droppedPastedText: true };
}
