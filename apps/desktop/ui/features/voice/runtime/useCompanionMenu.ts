import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import {
  companionChoose,
  companionMenu,
  companionMenuSide,
  onCompanionDismiss,
  type CompanionChoiceKind,
  type MenuSide,
} from '../../../platform/tauri/companion.js';

/** How long a menu is left to fade out before the window gives its room back: a little over `--duration-fast`, so the fade is never cut. */
export const MENU_EXIT_MS = 140;

/**
 * Room beyond the menu's own height the window takes, in points: the 4 between the pill and the menu,
 * which leaves the menu the same 8-point inset from the window's edge that the pill has on its other side.
 */
export const MENU_ROOM_PAD = 4;

/** The menus the pill can open. Only one is ever open, because they share the one window and the one spot. */
export type MenuKind = 'place' | 'agent' | 'model';

export interface OpenMenu {
  kind: MenuKind;
  /** The side of the pill the menu is on, once the shell has said. Null until then. */
  side: MenuSide | null;
  /** The window has room for it, so it can be shown. */
  ready: boolean;
  /** It is fading out, and the window gives its room back when that is done. */
  closing: boolean;
}

export interface CompanionMenu {
  open: OpenMenu | null;
  /** Open this menu, or close it if it is the open one. Opening one while another is open swaps them. */
  toggle: (kind: MenuKind) => void;
  close: () => void;
  /**
   * Tell the shell what was picked. Choosing a place, agent or model closes the menu, as in the
   * prompt box. An effort leaves it open, because the person is still dragging the meter.
   */
  pick: (kind: CompanionChoiceKind, id: string) => void;
  /** The open menu's own height, in points, which is how much room the window has to make. */
  measure: (height: number) => void;
  /** The window was put back by the shell (the pill went away): forget the menu without asking. */
  reset: () => void;
}

/**
 * Opens and closes the pill's menus in its window, which has to be made taller first. The menu is
 * drawn out of sight to be measured, the shell is asked which side has room, the page lays itself out
 * for that side, then the window grows and the menu eases in, so nothing moves under the person's
 * eye. Closing eases out first and gives the room back after.
 *
 * It also closes when the person clicks anywhere else: in the pill's own window (any click that is
 * not on the menu or on a button that opens one), or outside it, which only the shell can see and
 * reports as a dismiss. A menu that has nothing left to offer closes by itself.
 *
 * Each ask of the shell is numbered, so an answer that arrives after a later one is ignored, and the
 * shell has always been told the last thing the person did.
 */
export function useCompanionMenu(available: Readonly<Record<MenuKind, boolean>>): CompanionMenu {
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const now = useRef<OpenMenu | null>(null);
  const turn = useRef(0);
  /** The room the shell was last asked to make, 0 when it has not been asked or has been told to give it back. */
  const asked = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const commit = useCallback((next: OpenMenu | null) => {
    now.current = next;
    setOpen(next);
  }, []);

  const close = useCallback(() => {
    const menu = now.current;
    if (menu === null || menu.closing) return;
    clearTimeout(timer.current);
    const mine = (turn.current += 1);
    commit({ ...menu, closing: true });
    timer.current = setTimeout(() => {
      if (turn.current !== mine) return;
      const had = asked.current > 0;
      asked.current = 0;
      // The menu stays laid out for its side until the window is back to the pill's size, so the pill never lands mid-window.
      void (had ? companionMenu(0).catch(() => undefined) : Promise.resolve()).then(() => {
        if (turn.current === mine) commit(null);
      });
    }, MENU_EXIT_MS);
  }, [commit]);

  const reset = useCallback(() => {
    clearTimeout(timer.current);
    turn.current += 1;
    asked.current = 0;
    commit(null);
  }, [commit]);

  const toggle = useCallback((kind: MenuKind) => {
    const menu = now.current;
    if (menu !== null && !menu.closing && menu.kind === kind) {
      close();
      return;
    }
    if (!available[kind]) return;
    clearTimeout(timer.current);
    turn.current += 1;
    // Reopened mid-fade, before the window gave its room back: the menu is still measured and the
    // window still tall, so it just eases back in. Hiding it to measure again would blink it away.
    if (menu !== null && menu.closing && menu.kind === kind && menu.ready && asked.current > 0) {
      commit({ ...menu, closing: false });
      return;
    }
    // Swapping keeps the side, because the window is already on it; the new menu waits to be measured.
    commit({ kind, side: menu?.side ?? null, ready: false, closing: false });
  }, [available, close, commit]);

  const measure = useCallback((height: number) => {
    const menu = now.current;
    if (menu === null || menu.closing || !(height > 0)) return;
    const extra = Math.ceil(height) + MENU_ROOM_PAD;
    if (extra === asked.current && menu.ready) return;
    const mine = (turn.current += 1);
    asked.current = extra;
    void (async () => {
      try {
        const side = await companionMenuSide(extra);
        if (turn.current !== mine || now.current === null) return;
        // Drawn for that side now, not on React's next turn: the window must not grow under a pill laid out for the other.
        if (side !== now.current.side) flushSync(() => commit({ ...now.current!, side }));
        await companionMenu(extra);
        if (turn.current !== mine || now.current === null) return;
        commit({ ...now.current, ready: true });
      } catch {
        if (turn.current === mine) reset();
      }
    })();
  }, [commit, reset]);

  const pick = useCallback((kind: CompanionChoiceKind, id: string) => {
    void companionChoose(kind, id).catch(() => undefined);
    if (kind !== 'effort') close();
  }, [close]);

  const openKind = open !== null && !open.closing ? open.kind : null;
  useEffect(() => {
    if (openKind !== null && !available[openKind]) close();
  }, [openKind, available, close]);

  // A click that is not on the menu or on a button that opens one closes it. Those buttons decide for themselves.
  useEffect(() => {
    if (openKind === null) return undefined;
    const outside = (event: PointerEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-companion-menu], [aria-haspopup]')) return;
      close();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [openKind, close]);

  // A click outside the window never reaches the page; the shell watches for it and says so.
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    void onCompanionDismiss(close).then((unlisten) => { if (live) stop = unlisten; else unlisten(); });
    return () => { live = false; stop?.(); };
  }, [close]);

  useEffect(() => () => clearTimeout(timer.current), []);
  return { open, toggle, close, pick, measure, reset };
}
