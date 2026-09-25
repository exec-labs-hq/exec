import { useCanvasRefs } from './model/refs.js';
import { APPEND_HIGHLIGHT_MS, HEADING_SCROLL_OFFSET } from './model/constants.js';
import type { CanvasBinding, UseCanvasOptions } from './model/contracts.js';
import { useCanvasApi } from './runtime/createCanvasApi.js';
import { useCanvasRuntime } from './hooks/useCanvasRuntime.js';
import { useCanvasStructure } from './hooks/useCanvasStructure.js';

export { APPEND_HIGHLIGHT_MS, HEADING_SCROLL_OFFSET };
export type {
  CanvasApi,
  CanvasBinding,
  CanvasDisplay,
  EditorRange,
  UseCanvasOptions,
} from './model/contracts.js';

/** Shared CodeMirror binding for workspace Markdown documents. */
export function useCanvas(options: UseCanvasOptions): CanvasBinding {
  const refs = useCanvasRefs(options);
  const structure = useCanvasStructure(refs, options.onActiveHeadingChange);
  const containerRef = useCanvasRuntime(options, refs, structure);
  const api = useCanvasApi(refs);
  return { containerRef, api };
}
