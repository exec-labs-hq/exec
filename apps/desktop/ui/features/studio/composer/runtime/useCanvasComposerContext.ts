import { useEffect, useMemo, useRef, useState } from 'react';
import type { ComposerContextItem } from '../../../conversations/composer/context/public.js';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import {
  CHIP_VISIBLE, HERE_ID, HERE_ITEM, OVERFLOW_ID, chipItems, selectionChips,
  type CanvasComposerIdentity, type CanvasComposerSnapshot,
} from '../model/composer-chip.js';
import { selectTimelineSnapshot } from '../../timeline/model/timeline-selectors.js';
import { summarizeTimeline, type TimelineContextSummary } from '../model/timeline-context.js';
import { readBrand, type BrandKit } from '../../model/brand.js';
import { useCanvasComposerSession } from './useCanvasComposerSession.js';

export interface CanvasComposerContext {
  snapshot: CanvasComposerSnapshot | null;
  /** Timeline settings and counts for the chat context; null without timeline content. */
  timeline: TimelineContextSummary | null;
  /** The canvas's brand variables for the chat context. */
  brand: BrandKit | null;
  contextItems: readonly ComposerContextItem[];
  /** Hides one chip for the current selection revision; the selection itself is never changed. */
  remove: (itemId: string) => void;
  /** After a successful submit: hides exactly that snapshot, only if nothing changed meanwhile. */
  consume: (captured: CanvasComposerSnapshot) => void;
  verify: (captured: CanvasComposerSnapshot) => boolean;
  /** Adds a layer as an explicit chip; false when it no longer exists on the current page. */
  addMention: (nodeId: string) => boolean;
  /**
   * Replaces the explicit layer chips and the placement (a right-click prompt intent). False, changing
   * nothing, without a live ready editor or when a named layer no longer exists.
   */
  setExplicit: (nodeIds: readonly string[], placement: CanvasComposerSnapshot['placement']) => boolean;
}

const EVENTS = ['selection:changed', 'page:changed', 'history:changed', 'graph:replaced', 'node:deleted'] as const;
const INERT: CanvasComposerContext = {
  snapshot: null, timeline: null, brand: null, contextItems: [], remove: () => {}, consume: () => {}, verify: () => false, addMention: () => false, setExplicit: () => false,
};

/** The selection chips of the Canvas the composer is aimed at, derived from its live replica. */
export function useCanvasComposerContext(tab: CanvasWorkspaceTab | null): CanvasComposerContext {
  const { lifetimeKey, session, view } = useCanvasComposerSession(tab);
  const editor = session && view?.state === 'ready' ? view.editor : null;
  const revisionRef = useRef(0);
  const [revision, setRevision] = useState(0);
  const [hidden, setHidden] = useState<{ revision: number; ids: ReadonlySet<string> }>({ revision: -1, ids: new Set() });
  const [mentions, setMentions] = useState<{ editor: unknown; pageId: string; ids: readonly string[] }>({ editor: null, pageId: '', ids: [] });
  const [placement, setPlacement] = useState<{ editor: unknown; pageId: string; at: { x: number; y: number } } | null>(null);
  const live = { tab, lifetimeKey, session, editor };
  const liveRef = useRef(live);
  liveRef.current = live;

  useEffect(() => {
    if (!editor) return;
    const bump = () => { revisionRef.current += 1; setRevision(revisionRef.current); };
    const stops = EVENTS.map((name) => editor.onEditorEvent(name, bump));
    return () => stops.forEach((stop) => stop());
  }, [editor]);

  // `view` is replaced on every committed change, so this cannot go stale and costs nothing while nothing changes.
  const timeline = useMemo(() => (view?.project ? summarizeTimeline(selectTimelineSnapshot(view.project, null)) : null), [view]);
  const brand = useMemo(() => (editor ? readBrand(editor) : null), [view, editor]);
  const pageId = editor?.state.currentPageId ?? '';
  const mentionIds = mentions.editor === editor && mentions.pageId === pageId ? mentions.ids : [];
  const built = useMemo(() => {
    if (!editor || !tab || !session) return null;
    const { chips, overLimit } = selectionChips(editor, mentionIds);
    const identity: CanvasComposerIdentity = {
      lifetimeKey, tabId: tab.id, projectId: tab.projectId, pageId: editor.state.currentPageId, session, editor,
    };
    return { identity, chips, overLimit };
    // `revision` is the invalidation signal for the engine's own mutable state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, tab, session, lifetimeKey, revision, mentionIds]);

  if (!built) return INERT;
  const hiddenIds = hidden.revision === revision ? hidden.ids : new Set<string>();
  const chips = built.chips.filter((chip) => !hiddenIds.has(chip.nodeId));
  const heldPlacement = placement && placement.editor === editor && placement.pageId === pageId ? { at: placement.at } : null;
  const snapshot: CanvasComposerSnapshot = { identity: built.identity, revision, chips, placement: heldPlacement, overLimit: built.overLimit };

  const verify = (captured: CanvasComposerSnapshot): boolean => {
    const now = liveRef.current;
    const id = captured.identity;
    return now.tab !== null && now.lifetimeKey === id.lifetimeKey && now.tab.id === id.tabId && now.tab.projectId === id.projectId
      && now.session === id.session && now.editor === id.editor && id.editor.state.currentPageId === id.pageId
      && revisionRef.current === captured.revision;
  };
  return {
    snapshot,
    timeline,
    brand,
    contextItems: [...(heldPlacement ? [HERE_ITEM] : []), ...chipItems(chips, built.overLimit)],
    verify,
    remove: (itemId) => {
      if (itemId === HERE_ID) { setPlacement(null); return; }
      const ids = itemId === OVERFLOW_ID ? chips.slice(CHIP_VISIBLE).map((chip) => chip.nodeId) : [itemId.replace(/^canvas:/, '')];
      setHidden({ revision: revisionRef.current, ids: new Set([...(hidden.revision === revisionRef.current ? hidden.ids : []), ...ids]) });
      setMentions((current) => ({ ...current, ids: current.ids.filter((id) => !ids.includes(id)) }));
    },
    consume: (captured) => {
      if (!verify(captured)) return;
      setPlacement(null);
      const ids = captured.chips.map((chip) => chip.nodeId);
      setHidden({ revision: revisionRef.current, ids: new Set(ids) });
      setMentions((current) => ({ ...current, ids: current.ids.filter((id) => !ids.includes(id)) }));
    },
    addMention: (nodeId) => {
      if (!editor || !editor.graph.getNode(nodeId)) return false;
      setMentions({ editor, pageId, ids: mentionIds.includes(nodeId) ? mentionIds : [...mentionIds, nodeId] });
      setHidden((current) => ({ ...current, ids: new Set([...current.ids].filter((id) => id !== nodeId)) }));
      return true;
    },
    setExplicit: (nodeIds, next) => {
      if (!editor || nodeIds.some((id) => !editor.graph.getNode(id))) return false;
      setMentions({ editor, pageId, ids: [...new Set(nodeIds)] });
      setHidden((current) => ({ ...current, ids: new Set([...current.ids].filter((id) => !nodeIds.includes(id))) }));
      setPlacement(next ? { editor, pageId, at: { x: next.at.x, y: next.at.y } } : null);
      return true;
    },
  };
}
