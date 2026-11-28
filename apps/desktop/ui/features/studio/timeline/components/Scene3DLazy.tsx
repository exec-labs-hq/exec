import { lazy, Suspense, type ComponentProps } from 'react';
import type { Scene3DEditor } from './Scene3DEditor.js';
import type { Scene3DInspector } from './Scene3DInspector.js';
import type { Scene3DPresetModal } from './Scene3DPresetModal.js';

/**
 * 3D scene UI loads on demand: a 2D-only Studio session never fetches the editor, inspector, or preset picker.
 * Callers must keep these out of eager imports; lazy-chunk-boundaries.test.ts enforces it.
 */
const EditorChunk = lazy(() => import('./Scene3DEditor.js').then((m) => ({ default: m.Scene3DEditor })));
const InspectorChunk = lazy(() => import('./Scene3DInspector.js').then((m) => ({ default: m.Scene3DInspector })));
const PresetModalChunk = lazy(() => import('./Scene3DPresetModal.js').then((m) => ({ default: m.Scene3DPresetModal })));

export function LazyScene3DEditor(props: ComponentProps<typeof Scene3DEditor>) {
  return <Suspense fallback={null}><EditorChunk {...props} /></Suspense>;
}

export function LazyScene3DInspector(props: ComponentProps<typeof Scene3DInspector>) {
  return <Suspense fallback={null}><InspectorChunk {...props} /></Suspense>;
}

/** Mounted only once opened, so the picker chunk is fetched on first use. */
export function LazyScene3DPresetModal(props: ComponentProps<typeof Scene3DPresetModal>) {
  return props.open ? <Suspense fallback={null}><PresetModalChunk {...props} /></Suspense> : null;
}
