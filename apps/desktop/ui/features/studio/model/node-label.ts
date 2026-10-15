/** A scene node type as the inspector shows it: `BOOLEAN_OPERATION` reads "Boolean operation". */
export function nodeTypeLabel(type: string): string {
  const words = type.toLowerCase().replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
