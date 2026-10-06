let pending: string | null = null;
const listeners = new Set<(text: string) => void>();
export function publishLoopsNotice(text: string): void {
  if (!listeners.size) {pending = text; return;}
  for (const listener of listeners) listener(text);
}
export function subscribeLoopsNotice(listener: (text: string) => void): () => void {
  listeners.add(listener);
  if (pending) {const text = pending; pending = null; listener(text);}
  return () => {listeners.delete(listener);};
}
