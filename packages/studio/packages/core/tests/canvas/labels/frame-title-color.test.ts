import { expect, test } from "vitest";
import { frameTitleColor } from "#core/canvas/labels/style";
import type { SkiaRenderer } from "#core/canvas/renderer";

const SELECTION = [0.1, 0.5, 1, 1];
const renderer = (pageColor: { r: number; g: number; b: number; a: number }) =>
  ({
    pageColor,
    selColor: () => SELECTION,
    ck: { Color4f: (r: number, g: number, b: number, a: number) => [r, g, b, a] },
  }) as unknown as SkiaRenderer;
const unselected = (pageColor: { r: number; g: number; b: number; a: number }) =>
  frameTitleColor(renderer(pageColor), false) as unknown as number[];

const DARK_FLOOR = { r: 18 / 255, g: 19 / 255, b: 22 / 255 };      // Representative dark floor.
const LIGHT_FLOOR = { r: 236 / 255, g: 236 / 255, b: 234 / 255 };  // Representative light floor.

test("an unselected frame name on the dark presentation floor (alpha 0) is drawn light, faded to half alpha", () => {
  expect(unselected({ ...DARK_FLOOR, a: 0 })).toEqual([1, 1, 1, 0.5]);
});

test("the light presentation floor (alpha 0) keeps a dark frame name", () => {
  expect(unselected({ ...LIGHT_FLOOR, a: 0 })).toEqual([0, 0, 0, 0.5]);
});

test("control: an opaque dark page color already yields a light name and an opaque light page a dark name", () => {
  expect(unselected({ ...DARK_FLOOR, a: 1 })).toEqual([1, 1, 1, 0.5]);
  expect(unselected({ ...LIGHT_FLOOR, a: 1 })).toEqual([0, 0, 0, 0.5]);
});

test("control: a selected or hovered frame uses the selection color regardless of the floor", () => {
  expect(frameTitleColor(renderer({ ...DARK_FLOOR, a: 0 }), true)).toBe(SELECTION);
});
