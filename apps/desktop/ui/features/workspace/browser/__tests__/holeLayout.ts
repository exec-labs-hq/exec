import { vi } from 'vitest';

/** jsdom has no layout: give every element a real size, as a laid out browser pane has. Undone by `vi.restoreAllMocks`. */
export function stubMeasuredHole(width = 800, height = 600): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ left: 0, top: 0, right: width, bottom: height, x: 0, y: 0, width, height, toJSON: () => ({}) }),
  );
}
