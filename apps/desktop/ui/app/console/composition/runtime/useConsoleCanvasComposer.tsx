import { createElement } from 'react';
import { isEditorSurface } from '../../../../entities/workspace-tab/model/canvas-tabs.js';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type {
  ComposerContextItem, ComposerMentionSource, ComposerSelectorAccessory,
} from '../../../../features/conversations/composer/context/public.js';
import {
  CANVAS_CONTEXT_ID,
  CanvasGenerateModelPill,
  canvasChatContext,
  useCanvasComposerContext,
  useImageModelChoice,
  useLayerMentionSource,
  useMediaModelChoice,
} from '../../../../features/studio/public.js';
import { useConsoleCanvasIntent } from './useConsoleCanvasIntent.js';

export interface ConsoleCanvasComposer {
  /** The focused canvas. It routes nothing: every message goes to the chat. Prefill requests aimed at it are applied. */
  canvasContextTabId: string | null;
  contextItems: readonly ComposerContextItem[];
  onRemoveContextItem: (id: string) => void;
  onContextConsumed: () => void;
  selectorAccessory: ComposerSelectorAccessory | null;
  mentionSource: ComposerMentionSource | null;
  /** Prompt intent for the tab whose chrome raised it; focuses that tab, never submits. */
  focusPrompt: ReturnType<typeof useConsoleCanvasIntent>;
}

/**
 * Everything the dock adds while a Canvas is in focus: its selection chips and one canvas chip that carries the
 * canvas, selection and generate model to the chat as context, the generate model pill and the `@layer` source.
 * The message itself is an ordinary chat message. With no focused Canvas every field passes the ordinary
 * composer's values through.
 */
export function useConsoleCanvasComposer({ promptCanvas, contextItems, onRemoveContextItem, onContextConsumed, pinCanvas, releaseCanvasPin, requestFocus, postDraft }: {
  promptCanvas: CanvasWorkspaceTab | null;
  contextItems: readonly ComposerContextItem[];
  onRemoveContextItem: (id: string) => void;
  onContextConsumed: () => void;
  pinCanvas: (tabId: string) => void;
  releaseCanvasPin: () => void;
  requestFocus: () => void;
  postDraft: (request: { targetTabId: string; text: string }) => void;
}): ConsoleCanvasComposer {
  const editor = promptCanvas !== null && isEditorSurface(promptCanvas);
  const chips = useCanvasComposerContext(promptCanvas);
  const image = useImageModelChoice(editor ? null : promptCanvas);
  const media = useMediaModelChoice(promptCanvas);
  const mentionSource = useLayerMentionSource(promptCanvas, chips);
  const focusPrompt = useConsoleCanvasIntent({
    promptCanvasId: promptCanvas?.id ?? null, setExplicit: chips.setExplicit, pinCanvas, requestFocus, postDraft,
  });
  if (!promptCanvas) {
    return { canvasContextTabId: null, contextItems, onRemoveContextItem, onContextConsumed, selectorAccessory: null, mentionSource: null, focusPrompt };
  }
  // The editor draws no canvas, so the canvas's selection is never offered to the prompt from it.
  const captured = editor ? null : chips.snapshot;
  const label = image.catalog.catalog?.models.find((model) => model.ref === image.choice.ref)?.name;
  const chipSummaryFor = (chipMap: Readonly<Record<string, string | number | boolean | undefined>>) => {
    const setChips: Record<string, string | number | boolean> = {};
    const autoKeys: string[] = [];
    for (const [k, v] of Object.entries(chipMap)) {
      if (v === 'auto') autoKeys.push(k);
      else if (v !== undefined) setChips[k] = v;
    }
    return { setChips, autoKeys };
  };
  const audioEntryFor = (kind: 'music' | 'voice' | 'sfx') => {
    const ref = media.selectedAudioModels[kind] ?? media.savedAudio[kind].model ?? media.audioCatalogs[kind]?.defaultRef ?? null;
    const modelLabel = ref ? media.audioCatalogs[kind]?.models.find((m) => m.ref === ref)?.name : undefined;
    return {
      ref,
      ...(modelLabel ? { label: modelLabel } : {}),
      ...chipSummaryFor(media.audioChips[kind]),
    };
  };
  const audioModels = editor ? {
    music: audioEntryFor('music'),
    voice: audioEntryFor('voice'),
    sfx: audioEntryFor('sfx'),
  } : null;
  const canvasChip = canvasChatContext({
    title: promptCanvas.title,
    projectId: promptCanvas.projectId,
    draft: promptCanvas.draft === true,
    ...(editor ? { surface: 'editor' as const } : {}),
    snapshot: captured,
    generateModel: image.choice.ref,
    ...(label ? { generateModelLabel: label } : {}),
    imageChips: chipSummaryFor(media.imageChips),
    ...(audioModels ? { audioModels } : {}),
    // Only the editor works on the timeline; a design canvas adds no video to the prompt.
    timeline: editor ? chips.timeline : null,
    brand: chips.brand,
  });
  return {
    canvasContextTabId: promptCanvas.id,
    contextItems: [canvasChip, ...(editor ? [] : chips.contextItems), ...contextItems],
    onRemoveContextItem: (id) => {
      if (id === CANVAS_CONTEXT_ID) releaseCanvasPin();
      else if (id.startsWith('canvas:')) chips.remove(id);
      else onRemoveContextItem(id);
    },
    onContextConsumed: () => {
      onContextConsumed();
      if (captured) chips.consume(captured);
    },
    selectorAccessory: (context) => createElement(CanvasGenerateModelPill, { context, state: image, mediaState: media, audioEnabled: editor }),
    mentionSource: editor ? null : mentionSource,
    focusPrompt,
  };
}
