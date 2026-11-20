import type { Tool } from "@exec-studio/core/editor";
import type { SketchStyle } from "@exec-studio/core/sketch";
import type {
  CanvasInputController,
  CanvasContextMenuEvent,
} from "@exec-studio/input";
import type { CanvasPreset } from "@exec-studio/core/exec-frame-presets";
import type { Rect } from "@exec-studio/scene-graph/primitives";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import type { CanvasImportToastData } from "./import-notice.js";
import type { StudioProjectView } from "./project-view.js";
export type { CanvasPreset } from "@exec-studio/core/exec-frame-presets";
export type CanvasPromptIntent =
  | { kind: "selection" }
  | { kind: "timeline_audio" }
  | { kind: "generate_here"; at: { x: number; y: number } }
  | { kind: "generate_into"; nodeId: string }
  | { kind: "new_version"; nodeId: string };
export type CanvasPanel = "left" | "inspector";
/** User preference (contracts 11.7 "Panel visibility"): Layers starts open and the inspector starts hidden. */
export interface CanvasPanelsState {
  readonly left: boolean;
  readonly inspector: boolean;
  readonly focus: CanvasPanel;
}
export interface CanvasChromeProps {
  tab: CanvasWorkspaceTab;
  view: StudioProjectView;
  input: CanvasInputController | null;
  bottomInset: number;
  getDrawingStyle?: (tool: Tool) => SketchStyle;
  toolLocked?: boolean;
  onDrawingStyleChange?: (patch: SketchStyle) => void;
  onToggleToolLock?: () => void;
  hidden: boolean;
  showRulers: boolean;
  presetsOpen: boolean;
  contextMenu: CanvasContextMenuEvent | null;
  onDismissContextMenu: () => void;
  panels: CanvasPanelsState;
  onTogglePanel: (panel: CanvasPanel) => void;
  onToggleChrome: () => void;
  onToggleRulers: () => void;
  onOpenPresets: () => void;
  onDismissPresets: () => void;
  onCreatePreset: (preset: CanvasPreset) => void;
  onImport: () => Promise<void>;
  onImportAt?: (at: { x: number; y: number }) => Promise<void>;
  onAddImageFill?: (nodeId: string) => Promise<void>;
  /** Rejects when nothing could be copied; a copy with nothing selected resolves without touching the pasteboard. */
  onCopySelection: () => Promise<void>;
  onPasteAt: (at?: { x: number; y: number }) => Promise<void>;
  importError?: string | null;
  importToast?: CanvasImportToastData | null;
  onDismissImportToast?: () => void;
  onSettle: () => Promise<void>;
  isCurrent?: () => boolean;
  onFocusPrompt?: (intent: CanvasPromptIntent) => void;
  /** Fills the prompt box with starter text. */
  onCompose?: (prompt: string) => void;
  onOpenCanvas?: (slug: string, expectedProjectId?: string, isCurrent?: () => boolean, draft?: boolean) => Promise<string | null>;
  /** Opens this canvas in its own window; omitted where that is not offered. */
  onOpenWindow?: () => void;
  timelineOpen?: boolean;
  onToggleTimeline?: () => void;
  onAddSelectionToTimeline?: () => void;
  onClose: () => void;
  onObstaclesChange: (rects: readonly Rect[]) => void;
}
