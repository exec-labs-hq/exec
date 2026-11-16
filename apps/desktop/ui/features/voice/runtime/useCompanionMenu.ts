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

/** What a menu is showing. The model menu has two views, and the others have one, named for themselves. */
export type MenuView = 'place' | 'agent' | 'effort' | 'models';

const defaultView = (kind: MenuKind): MenuView => (kind === 'model' ? 'effort' : kind);

export interface OpenMenu {
  kind: MenuKind;
  view: MenuView;
  /** The side of the pill the menu is on, once the shell has said. Null until then. */
  side: MenuSide | null;
  /** The window has room for it, so it can be shown. */
  ready: boolean;
  /** It is fading out, and the window gives its room back when that is done. */
  closing: boolean;
}

export interface CompanionMenu {
  open: OpenMenu | null;
  /**
   * What is about to replace the open menu, drawn out of sight so it can be measured. The open menu
   * stays on screen until the window has room for this one, so a swap never blinks or clips.
   */
  next: OpenMenu | null;
  /**
   * Open this menu, or close it if it is the open one. Opening one while another is open swaps them.
   * `view` is the one it opens on, which is its own unless it has several.
   */
  toggle: (kind: MenuKind, view?: MenuView) => void;
  /** Show another view of the open menu, which swaps in the same way. */
  show: (view: MenuView) => void;
  close: () => void;
  /**
   * Tell the shell what was picked. Choosing a place, agent or model closes the menu, as in the
   * prompt box. An effort leaves it open, because the person is still dragging the meter.
   */
  pick: (kind: CompanionChoiceKind, id: string) => void;
  /** The open menu's own height, in points, which is how much room the window has to make. */
  measure: (height: number) => void;
  /** The same for the menu waiting to replace it. */
  measureNext: (height: number) => void;
  /** The window was put back by the shell (the pill went away): forget the menu without asking. */
  reset: () => void;
}

/**
 * Opens and closes the pill's menus in its window, which has to be made taller first. The menu is
 * drawn out of sight to be measured, the shell is asked which side has room, the page lays itself out
 * for that side, then the window grows and the menu appears, so nothing moves under the person's
 * eye. Closing eases out first and gives the room back after.
 *
 * It also closes when the person clicks anywhere else: in the pill's own window (any click that is
 * not on the menu or on a button that opens one), or outside it, which only the shell can see and
 * reports as a dismiss. A menu that has nothing left to offer closes by itself.
 *
 * A swap (another menu, or another view of the same one) keeps the open menu on screen while the next
 * is measured. A taller next menu gets its room first, so it is never drawn into a window too small
 * for it; a shorter one replaces the open one first, so the open one is never cut off by the window
 * shrinking under it. Either way the menu hangs from the pill, so the room added or taken is empty.
 *
 * Each ask of the shell is numbered, so an answer that arrives after a later one is ignored, and the
 * shell has always been told the last thing the person did. The same size is never asked twice
 * while the first ask is still being answered.
 */
export function useCompanionMenu(available: Readonly<Record<MenuKind, boolean>>): CompanionMenu {
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const [next, setNext] = useState<OpenMenu | null>(null);
  const now = useRef<OpenMenu | null>(null);
  const later = useRef<OpenMenu | null>(null);
  const turn = useRef(0);
  /** The size being asked for, and the turn it was asked in: while that turn is current, asking again is a repeat. */
  const asking = useRef<{ turn: number; extra: number } | null>(null);
  /** The room the shell was last asked to make, 0 when it has not been asked or has been told to give it back. */
  const asked = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const commit = useCallback((next: OpenMenu | null) => {
    now.current = next;
    setOpen(next);
  }, []);

  const stage = useCallback((menu: OpenMenu | null) => {
    later.current = menu;
    setNext(menu);
  }, []);

  const close = useCallback(() => {
    const menu = now.current;
    if (menu === null || menu.closing) return;
    clearTimeout(timer.current);
    stage(null);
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
  }, [commit, stage]);

  const reset = useCallback(() => {
    clearTimeout(timer.current);
    turn.current += 1;
    asked.current = 0;
    stage(null);
    commit(null);
  }, [commit, stage]);

  const toggle = useCallback((kind: MenuKind, view: MenuView = defaultView(kind)) => {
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
      stage(null);
      commit({ ...menu, closing: false });
      return;
    }
    // Swapping keeps the side, because the window is already on it. A menu that is on screen stays
    // there until the next one is measured and has its room; one that was never shown has nothing to keep.
    if (menu !== null && !menu.closing && menu.ready) {
      stage({ kind, view, side: menu.side, ready: false, closing: false });
      return;
    }
    stage(null);
    commit({ kind, view, side: menu?.side ?? null, ready: false, closing: false });
  }, [available, close, commit, stage]);

  const show = useCallback((view: MenuView) => {
    const menu = now.current;
    if (menu === null || menu.closing || !menu.ready || menu.view === view) return;
    turn.current += 1;
    stage({ kind: menu.kind, view, side: menu.side, ready: false, closing: false });
  }, [stage]);

  /** Whether this size is already being asked for in the turn that is still current. */
  const repeats = useCallback((extra: number): boolean => asking.current?.turn === turn.current && asking.current.extra === extra, []);

  const measure = useCallback((height: number) => {
    const menu = now.current;
    if (menu === null || menu.closing || !(height > 0)) return;
    const extra = Math.ceil(height) + MENU_ROOM_PAD;
    if ((extra === asked.current && menu.ready) || repeats(extra)) return;
    const mine = (turn.current += 1);
    asking.current = { turn: mine, extra };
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
  }, [commit, repeats, reset]);

  const measureNext = useCallback((height: number) => {
    const target = later.current;
    if (target === null || now.current === null || !(height > 0)) return;
    const extra = Math.ceil(height) + MENU_ROOM_PAD;
    if (repeats(extra)) return;
    const mine = (turn.current += 1);
    asking.current = { turn: mine, extra };
    void (async () => {
      try {
        const side = await companionMenuSide(extra);
        if (turn.current !== mine || now.current === null) return;
        if (side !== now.current.side) flushSync(() => commit({ ...now.current!, side }));
        const grows = extra >= asked.current;
        if (grows) {
          asked.current = extra;
          await companionMenu(extra);
          if (turn.current !== mine || now.current === null) return;
        }
        asked.current = extra;
        // Drawn now, so a window that is about to shrink never takes the old menu's place from under it.
        flushSync(() => {
          stage(null);
          commit({ ...target, side, ready: true });
        });
        if (!grows) await companionMenu(extra);
      } catch {
        if (turn.current === mine) reset();
      }
    })();
  }, [commit, repeats, reset, stage]);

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
  return { open, next, toggle, show, close, pick, measure, measureNext, reset };
}
