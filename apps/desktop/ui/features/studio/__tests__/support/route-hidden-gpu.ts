// Only unavailable Node GPU/WASM drawing is replaced. The actual surface,
// lifecycle, scheduling, generation needsFrame and input controller stay real.
import { vi } from 'vitest';
import type { Editor, EditorState } from '@exec-studio/core/editor';
import type { SceneGraph } from '@exec-studio/scene-graph';

const gpu = vi.hoisted(() => ({
  created: 0,
  destroyed: 0,
  draws: [] as Array<{ state: EditorState; graph: SceneGraph }>,
  preparation: null as Promise<object> | null,
}));

export { gpu };

vi.mock('@exec-studio/core/canvaskit', () => ({ getCanvasKit: () => gpu.preparation }));
vi.mock('@exec-studio/core/canvas', async original => ({
  ...(await original<typeof import('@exec-studio/core/canvas')>()),
  SkiaRenderer: class {
    imagePreviews = { setDecoder: vi.fn(), setPixelProvider: vi.fn() };
    tiledScene = { invalidateNode: vi.fn(), invalidateStructure: vi.fn() };
    invalidateVectorPath = vi.fn();
    invalidateNodePicture = vi.fn();
    constructor() { gpu.created++; }
    loadFonts() { return Promise.resolve(); }
    renderFromEditorState(state: EditorState, graph: SceneGraph) {
      gpu.draws.push({ state, graph });
    }
    destroy() { gpu.destroyed++; }
  },
}));
vi.mock('@exec-studio/input/surface/gl-surface', async original => ({
  ...(await original<typeof import('@exec-studio/input/surface/gl-surface')>()),
  makeGLSurface: () => ({
    surface: {}, glContext: { delete: vi.fn() }, glHandle: null, presentation: 'srgb',
  }),
}));

// vmThreads' native clone returns plain containers from Node's outer realm.
// Yjs compares constructors; re-home only the actual clone's plain containers.
export function installVmCloneBoundary() {
  const clone = globalThis.structuredClone;
  vi.stubGlobal('structuredClone', (value: unknown) => {
    const copied: unknown = clone(value);
    const seen = new WeakSet<object>();
    const rehome = (entry: unknown) => {
      if (!entry || typeof entry !== 'object' || seen.has(entry)) return;
      seen.add(entry);
      if (Array.isArray(entry)) Object.setPrototypeOf(entry, Array.prototype);
      else if (Object.prototype.toString.call(entry) === '[object Object]') Object.setPrototypeOf(entry, Object.prototype);
      else return; // Typed collections and all other native clone semantics stay intact.
      for (const child of Object.values(entry)) rehome(child);
    };
    rehome(copied);
    return copied;
  });
}

// Happy DOM has neither a browser CSS color resolver nor a real theme stylesheet.
// Supply just those computed values; retain the actual theme observer and owner.
export function installComputedTokens() {
  const original = globalThis.getComputedStyle;
  vi.stubGlobal('getComputedStyle', (element: Element) => {
    const style = original(element);
    return new Proxy(style, {
      get(target, key) {
        if (key === 'color') return 'rgb(20, 20, 20)';
        if (key === 'getPropertyValue') return (name: string) =>
          name.startsWith('--duration-') ? '1000' : name.startsWith('--') ? 'rgb(20, 20, 20)' : target.getPropertyValue(name);
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  });
}

export function installFrameQueue() {
  let next = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callbacks.set(++next, callback);
    return next;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
  // happy-dom 21 implements Web Animations, which makes the Astryx Spinner schedule its own animation frame.
  // That frame is not the Studio render loop this queue audits, so keep the Web Animations-free environment.
  Object.defineProperty(Element.prototype, 'getAnimations', { value: undefined, configurable: true, writable: true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(960);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(640);
  return {
    pending: () => callbacks.size,
    frame() {
      const pending = [...callbacks.values()];
      callbacks.clear();
      for (const callback of pending) callback(performance.now());
    },
  };
}

export const currentEditor = (session: { getSnapshot(): { editor: Editor | null } }): Editor => {
  const editor = session.getSnapshot().editor;
  if (!editor) throw new Error('FIXTURE ERROR (not RED): no current editor');
  return editor;
};
