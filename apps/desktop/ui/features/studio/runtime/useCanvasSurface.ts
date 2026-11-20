import { useEffect, useRef } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import { canvasCursor } from './canvas-cursors.js';
import { loadStudioCanvasKit } from './canvaskit-loader.js';
import {
  createCanvasInput, createCanvasSurface,
  type CanvasContextMenuEvent, type CanvasInputController,
  type CanvasInputHooks,
} from '@exec-studio/input';
import type { Rect } from '@exec-studio/scene-graph/primitives';
import type { PresentationThemeOwner } from './usePresentationThemeOwner.js';
import type { GenerationOverlayOwner } from './generation-overlay-owner.js';

interface SurfaceOptions {
  editor: Editor | null;
  /** Captured preparation for this attempt; absent callers use the existing shared loader. */
  canvasKit?: ReturnType<typeof loadStudioCanvasKit>;
  colorSpace: 'srgb' | 'display-p3';
  /** The always-mounted CanvasView's single presentation-theme owner (stable identity). */
  theme: PresentationThemeOwner;
  getCanEdit: () => boolean;
  sketchStyle?: CanvasInputHooks['sketchStyle'];
  getToolLocked?: CanvasInputHooks['getToolLocked'];
  isFocused: () => boolean;
  showRulers: boolean;
  /** Presentation-only generation placeholders (contracts 13.5); absent until the project is ready. */
  generation?: GenerationOverlayOwner | null;
  obstacles: readonly Rect[];
  onActivate: () => void;
  onContextMenu: (event: CanvasContextMenuEvent) => void;
  onImport: NonNullable<CanvasInputHooks['onImport']>;
  onInputChange: () => void;
  onInput: (input: CanvasInputController | null) => void;
  registerInput: (input: CanvasInputController, retireSurface: () => void,
    getViewportSize: () => { width: number; height: number }) => () => void;
  onError: (error: unknown) => void;
  /** Forwarded from the surface's existing resize path (CSS pixels). */
  onViewportResize?: (width: number, height: number) => void;
  /** Private bounded QA observers, captured by this exact mount owner (contracts 14.1). */
  onPresented?: (versions: { renderVersion: number; sceneVersion: number }) => void;
  onSurfaceReady?: (canvas: HTMLCanvasElement) => void;
  onSurfaceRetired?: () => void;
}

/** Visible pane owns GL/DOM input; provider owns editor/replica/history/queue. */
export function useCanvasSurface(options: SurfaceOptions) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef(options);
  latest.current = options;
  const surfaceRef = useRef<ReturnType<typeof createCanvasSurface> | null>(null);
  const publishedInput = useRef<CanvasInputController | null>(null);
  const { editor, colorSpace, canvasKit } = options;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !editor) return;
    const { onPresented, onSurfaceReady, onSurfaceRetired } = options;
    let retired = false;
    let released = false;
    const surface = createCanvasSurface();
    let input: CanvasInputController | null = null;
    const stops: Array<() => void> = [];
    const release = (settle: boolean) => {
      if (released) return;
      released = true;
      // Native retirement fences this captured owner before releasing it.
      try { if (settle && !retired) input?.settleInteractions(); }
      catch (error) { if (!retired) latest.current.onError(error); }
      finally {
        retired = true;
        try { onSurfaceRetired?.(); }
        catch (error) { latest.current.onError(error); }
        finally {
          for (const off of stops.splice(0)) off();
          input?.detach();
          surface.unmount();
          if (surfaceRef.current === surface) surfaceRef.current = null;
          if (input && publishedInput.current === input) {
            publishedInput.current = null;
            latest.current.onInput(null);
          }
        }
      }
    };
    try {
      input = createCanvasInput(editor, {
        isEnabled: () => !retired && latest.current.getCanEdit() && latest.current.isFocused(),
        getShowRulers: () => latest.current.showRulers,
        onActivate: () => { if (!retired) latest.current.onActivate(); },
        sketchStyle: () => latest.current.sketchStyle?.() ?? {},
        getToolLocked: () => latest.current.getToolLocked?.() ?? false,
        canNavigate: () => !retired && latest.current.isFocused(),
        onImport: request => retired ? undefined : latest.current.onImport(request),
        onChange: () => { if (!retired) latest.current.onInputChange(); },
      });
      // Register the captured input owner before asynchronous GPU initialization.
      const unregister = options.registerInput(input, () => release(false), () => ({
        width: canvas.clientWidth, height: canvas.clientHeight,
      }));
      if (retired) { unregister(); return; }
      stops.push(unregister);
    } catch (error) {
      release(false);
      latest.current.onError(error);
      return;
    }
    void (canvasKit ?? loadStudioCanvasKit()).then(ck => {
      if (retired || !input) return;
      try {
        // The owner (parent effect) validated the theme before this microtask; a missing one is the existing failure path.
        const owner = options.theme;
        if (!owner.getPresentationTheme()) throw new Error('Canvas theme is unavailable');
        onSurfaceReady?.(canvas);
        surface.mount(canvas, {
          ck, editor, colorSpace,
          onPresented: versions => { if (!retired) onPresented?.(versions); },
          getShowRulers: () => latest.current.showRulers,
          getOverlayObstacles: () => latest.current.obstacles,
          getPresentationTheme: owner.getPresentationTheme,
          getGenerationOverlay: () => latest.current.generation?.getGenerationOverlay() ?? null,
          onViewportResize: (width, height) => {
            if (!retired) latest.current.onViewportResize?.(width, height);
          },
        });
        stops.push(owner.registerRepaint(() => surface.requestRender()));
        const generation = latest.current.generation;
        if (generation) stops.push(generation.subscribe(() => surface.requestRender()));
        input.attach(canvas);
        stops.push(input.onCursorChange(cursor => { canvas.style.cursor = canvasCursor(cursor); }));
        stops.push(input.onContextMenu(event => latest.current.onContextMenu(event)));
        surfaceRef.current = surface;
        publishedInput.current = input;
        latest.current.onInput(input);
      } catch (error) {
        const wasRetired = retired;
        release(false);
        if (!wasRetired) latest.current.onError(error);
      }
    }).catch(error => {
      if (retired) return;
      release(false);
      latest.current.onError(error);
    });
    return () => release(true);
  }, [editor, colorSpace, canvasKit]);

  // Theme changes deliberately do not participate in the mount effect deps.
  useEffect(() => { surfaceRef.current?.requestRender(); }, [options.showRulers, options.obstacles]);
  return canvasRef;
}
