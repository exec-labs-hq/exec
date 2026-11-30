import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';

import { isScreenGesture, type ScreenPoint, type ScreenTool } from '../model/screen-practice.js';

const MAX_POINTS = 512;

function point(event: PointerEvent<HTMLDivElement>): ScreenPoint {
  const rect = event.currentTarget.getBoundingClientRect();
  const percent = (offset: number, extent: number): number => Math.min(100, Math.max(0, 100 * offset / Math.max(1, extent)));
  return [percent(event.clientX - rect.left, rect.width), percent(event.clientY - rect.top, rect.height)];
}

export function useScreenPractice(initialTool: ScreenTool = 'pencil') {
  const [tool, setTool] = useState<ScreenTool>(initialTool);
  const [points, setPoints] = useState<readonly ScreenPoint[]>([]);
  const [draft, setDraft] = useState<readonly ScreenPoint[] | null>(null);
  const userPickedRef = useRef(false);
  const gesture = useRef<{ id: number; surface: HTMLDivElement; points: readonly ScreenPoint[] } | null>(null);

  useEffect(() => {
    if (!userPickedRef.current) setTool(initialTool);
  }, [initialTool]);
  const releaseGesture = useCallback((): void => {
    const active = gesture.current;
    gesture.current = null;
    if (active?.surface.hasPointerCapture(active.id)) active.surface.releasePointerCapture(active.id);
    setDraft(null);
  }, []);

  const clear = useCallback((): void => {
    releaseGesture();
    setPoints([]);
  }, [releaseGesture]);

  function select(next: ScreenTool): void {
    userPickedRef.current = true;
    if (next === tool) return;
    clear();
    setTool(next);
  }

  function begin(event: PointerEvent<HTMLDivElement>): void {
    if (!event.isPrimary || event.button !== 0 || gesture.current !== null) return;
    userPickedRef.current = true;
    const surface = event.currentTarget;
    const points = [point(event)];
    surface.focus({ preventScroll: true });
    surface.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, surface, points };
    setDraft(points);
  }

  function move(event: PointerEvent<HTMLDivElement>): void {
    const active = gesture.current;
    if (active?.id !== event.pointerId) return;
    const next = point(event);
    const previous = active.points;
    if (tool === 'pencil' && previous.length >= MAX_POINTS) return;
    active.points = tool === 'area' ? [previous[0]!, next] : [...previous, next];
    setDraft(active.points);
  }

  function finishCurrentDrag(): readonly ScreenPoint[] | null {
    const active = gesture.current;
    if (!active) return null;
    releaseGesture();
    if (!isScreenGesture(tool, active.points)) return [];
    setPoints(active.points);
    return active.points;
  }

  function finish(event: PointerEvent<HTMLDivElement>): void {
    if (gesture.current?.id !== event.pointerId) return;
    move(event);
    finishCurrentDrag();
  }

  function cancel(event: PointerEvent<HTMLDivElement>): void {
    if (gesture.current?.id === event.pointerId) releaseGesture();
  }

  return { tool, points: draft ?? points, selection: points, drawing: draft !== null, clear, select, begin, move, finish, finishCurrentDrag, cancel };
}
