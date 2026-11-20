import { createElement } from 'react';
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

const SAVE_FAILED = "Couldn't save the canvas. Try again.";
const NEEDS_NAME = "Name this canvas to send it with your message.";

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
  /** Saves an unsaved focused canvas so agents can open it; rejects, and the message is not sent, when that fails. */
  saveBeforeSend: () => Promise<void>;
}

/**
 * Everything the dock adds while a Canvas is in focus: its selection chips and one canvas chip that carries the
 * canvas, selection and generate model to the chat as context, the generate model pill and the `@layer` source.
 * The message itself is an ordinary chat message. With no focused Canvas every field passes the ordinary
 * composer's values through.
 */
export function useConsoleCanvasComposer({ promptCanvas, contextItems, onRemoveContextItem, onContextConsumed, pinCanvas, releaseCanvasPin, requestFocus, postDraft, saveDraft }: {
  promptCanvas: CanvasWorkspaceTab | null;
  contextItems: readonly ComposerContextItem[];
  onRemoveContextItem: (id: string) => void;
  onContextConsumed: () => void;
  pinCanvas: (tabId: string) => void;
  releaseCanvasPin: () => void;
  requestFocus: () => void;
  postDraft: (request: { targetTabId: string; text: string }) => void;
  saveDraft: (tabId: string) => Promise<'saved' | 'needs-name' | 'failed'>;
}): ConsoleCanvasComposer {
  const chips = useCanvasComposerContext(promptCanvas);
  const image = useImageModelChoice(promptCanvas);
  const media = useMediaModelChoice(promptCanvas);
  const mentionSource = useLayerMentionSource(promptCanvas, chips);
  const focusPrompt = useConsoleCanvasIntent({
    promptCanvasId: promptCanvas?.id ?? null, setExplicit: chips.setExplicit, pinCanvas, requestFocus, postDraft,
  });
  const saveBeforeSend = async () => {
    if (!promptCanvas?.draft) return;
    const saved = await saveDraft(promptCanvas.id);
    if (saved === 'needs-name') throw new Error(NEEDS_NAME);
    if (saved !== 'saved') throw new Error(SAVE_FAILED);
  };
  if (!promptCanvas) {
    return { canvasContextTabId: null, contextItems, onRemoveContextItem, onContextConsumed, selectorAccessory: null, mentionSource: null, focusPrompt, saveBeforeSend };
  }
  const captured = chips.snapshot;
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
  const audioModels = {
    music: {
      ref: media.selectedAudioModels.music ?? media.savedAudio.music.model ?? media.audioCatalogs.music?.defaultRef ?? null,
      ...chipSummaryFor(media.audioChips.music),
    },
    voice: {
      ref: media.selectedAudioModels.voice ?? media.savedAudio.voice.model ?? media.audioCatalogs.voice?.defaultRef ?? null,
      ...chipSummaryFor(media.audioChips.voice),
    },
    sfx: {
      ref: media.selectedAudioModels.sfx ?? media.savedAudio.sfx.model ?? media.audioCatalogs.sfx?.defaultRef ?? null,
      ...chipSummaryFor(media.audioChips.sfx),
    },
  };
  const canvasChip = canvasChatContext({
    title: promptCanvas.title,
    projectId: promptCanvas.projectId,
    draft: promptCanvas.draft === true,
    snapshot: captured,
    generateModel: image.choice.ref,
    ...(label ? { generateModelLabel: label } : {}),
    imageChips: chipSummaryFor(media.imageChips),
    audioModels,
  });
  return {
    canvasContextTabId: promptCanvas.id,
    contextItems: [canvasChip, ...chips.contextItems, ...contextItems],
    onRemoveContextItem: (id) => {
      if (id === CANVAS_CONTEXT_ID) releaseCanvasPin();
      else if (id.startsWith('canvas:')) chips.remove(id);
      else onRemoveContextItem(id);
    },
    onContextConsumed: () => {
      onContextConsumed();
      if (captured) chips.consume(captured);
    },
    selectorAccessory: (context) => createElement(CanvasGenerateModelPill, { context, state: image, mediaState: media }),
    mentionSource,
    focusPrompt,
    saveBeforeSend,
  };
}
