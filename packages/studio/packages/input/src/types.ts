import type { CanvasKit } from "canvaskit-wasm";
import type { Editor } from "@exec-studio/core/editor";
import type { GenerationOverlay, RulerTheme } from "@exec-studio/core/canvas";
import type { Color, Rect } from "@exec-studio/scene-graph/primitives";
import type { SketchStyle } from "@exec-studio/core/sketch";

export type CanvasLabelKind =
  "section-title" | "frame-title" | "component-label";
export interface CanvasLabelEdit {
  nodeId: string;
  kind: CanvasLabelKind;
  value: string;
}
export interface CanvasPaddingEdit {
  nodeId: string;
  side: "top" | "right" | "bottom" | "left";
  value: number;
  previous: number;
}
export interface CanvasInputState {
  readonly cursorOverride: string | null;
  readonly canvasLabelEdit: CanvasLabelEdit | null;
  readonly autoLayoutPaddingEdit: CanvasPaddingEdit | null;
}
export interface CanvasImportRequest {
  source: "drop" | "clipboard";
  at: { x: number; y: number };
}
export interface CanvasInputHooks {
  sketchStyle?: () => SketchStyle;
  getToolLocked?: () => boolean;
  canNavigate?: () => boolean;
  isEnabled?: () => boolean;
  getShowRulers?: () => boolean;
  onActivate?: () => void;
  onCursorMove?: (documentX: number, documentY: number) => void;
  onImport?: (request: CanvasImportRequest) => void | Promise<void>;
  onChange?: () => void;
}
export interface CanvasContextMenuEvent {
  nativeEvent: MouseEvent;
  documentPoint: { x: number; y: number };
  screenPoint: { x: number; y: number };
}
export interface CanvasInputController {
  readonly state: CanvasInputState;
  attach(canvas: HTMLCanvasElement): void;
  settleInteractions(): void;
  detach(): void;
  onCursorChange(cb: (cursor: string) => void): () => void;
  onContextMenu(cb: (event: CanvasContextMenuEvent) => void): () => void;
  updateCanvasLabelEdit(value: string): void;
  commitCanvasLabelEdit(): void;
  cancelCanvasLabelEdit(): void;
  updateAutoLayoutPaddingEdit(value: number): void;
  commitAutoLayoutPaddingEdit(value: number): void;
  cancelAutoLayoutPaddingEdit(): void;
}
export interface CanvasPresentationTheme {
  floor: Color;
  rulers: RulerTheme;
}
export interface CanvasSurfaceMountOptions {
  ck: CanvasKit;
  editor: Editor;
  colorSpace: "srgb" | "display-p3";
  visible?: boolean;
  getShowRulers?: () => boolean;
  getOverlayObstacles?: () => readonly Rect[];
  getPresentationTheme?: () => CanvasPresentationTheme | null;
  getGenerationOverlay?: () => GenerationOverlay | null;
  onViewportResize?: (width: number, height: number) => void;
  onPresented?: (versions: { renderVersion: number; sceneVersion: number }) => void;
}
export interface CanvasSurfaceHandle {
  mount(canvas: HTMLCanvasElement, options: CanvasSurfaceMountOptions): void;
  unmount(): void;
  requestRender(): void;
  setVisible?: (visible: boolean) => void;
}
