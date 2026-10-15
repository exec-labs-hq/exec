import { getCanvasKit } from '@exec-studio/core/canvaskit';

let pending: ReturnType<typeof getCanvasKit> | null = null;

/** Multiple visible panes share the copied runtime's one initialization. */
export function loadStudioCanvasKit(): ReturnType<typeof getCanvasKit> {
  if (pending) return pending;
  const loading: ReturnType<typeof getCanvasKit> = getCanvasKit().catch((error: unknown) => {
    if (pending === loading) pending = null;
    throw error;
  });
  pending = loading;
  return loading;
}
