import type { VoiceScreenTool } from '../../../platform/tauri/voice-settings.js';

export type ScreenTool = VoiceScreenTool;
export type ScreenPoint = readonly [x: number, y: number];

export function screenArea([start, end]: readonly ScreenPoint[]): { x: number; y: number; width: number; height: number } {
  const [x1, y1] = start ?? [0, 0];
  const [x2, y2] = end ?? [x1, y1];
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x1 - x2), height: Math.abs(y1 - y2) };
}

export function isScreenGesture(tool: ScreenTool, points: readonly ScreenPoint[]): boolean {
  if (tool === 'area') {
    const { width, height } = screenArea(points);
    return width >= 2 && height >= 4;
  }
  const [startX, startY] = points[0] ?? [0, 0];
  return points.length >= 3 && points.some(([x, y]) => Math.abs(x - startX) >= 2 || Math.abs(y - startY) >= 4);
}

export const SCREEN_REPORT = [
  { label: 'Layout shift', value: '0.24' },
  { label: 'Load time', value: '1.8 s' },
] as const;
