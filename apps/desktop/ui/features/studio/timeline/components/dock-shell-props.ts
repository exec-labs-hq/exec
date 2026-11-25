import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { CanvasPreviewPort } from '../../model/contracts.js';
import type { SnapGuideLine } from '../model/snap.js';
import type { TimelineUiMode } from '../model/timeline-state.js';
import type { PlayerPopoutContext } from '../runtime/usePlayerPopoutSync.js';
import type { ExternalTimelineHover } from '../runtime/useTimelineDropTarget.js';

export interface TimelineImportTarget { readonly trackId?: string | undefined; readonly startFrame?: number | undefined }

export interface DockShellProps {
  readonly projectId: string; readonly clientId: string; readonly project: ProjectDoc;
  readonly editor?: Editor | null | undefined; readonly height?: number | undefined; readonly mode?: TimelineUiMode | undefined;
  /** The layout is the caller's and the person cannot expand or collapse it (the editor tab is always expanded). */
  readonly modeLocked?: boolean | undefined;
  readonly editorMediaAccess?: 'read' | 'write' | undefined;
  readonly containerHeight?: number | undefined; readonly surfaceVisible?: boolean | undefined;
  readonly popoutContext?: PlayerPopoutContext | undefined; readonly preview?: CanvasPreviewPort | undefined; readonly externalHover?: ExternalTimelineHover | null | undefined;
  readonly initialSelection?: ReadonlySet<string> | undefined; readonly initialSnapGuide?: SnapGuideLine | null | undefined;
  readonly onModeChange?: ((nextMode: TimelineUiMode) => void) | undefined;
  readonly onRevealNode?: ((nodeId: string) => void) | undefined;
  readonly onImportMedia?: ((target?: TimelineImportTarget) => void) | undefined;
  readonly onFocusPrompt?: (() => void) | undefined;
  readonly onCompose?: ((prompt: string) => void) | undefined;
  readonly onHeightChange?: ((nextHeight: number, containerHeight?: number) => void) | undefined;
}
