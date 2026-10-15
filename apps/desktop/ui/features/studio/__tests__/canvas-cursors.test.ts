import { describe, expect, test } from "vitest";
import { CURSOR_SIZE, canvasCursor } from "../runtime/canvas-cursors.js";

const custom = /^url\("data:image\/svg\+xml,[^"]+"\) \d+ \d+, (\w+)$/;

describe("canvasCursor", () => {
  test.each(["default", "crosshair", "grab", "grabbing"])("draws %s as a custom image that falls back to the system cursor", (keyword) => {
    const css = canvasCursor(keyword);
    expect(css).toMatch(custom);
    expect(css.match(custom)![1]).toBe(keyword);
  });

  test("gives every drawn cursor its own image", () => {
    const images = new Set(["default", "crosshair", "grab", "grabbing"].map(canvasCursor));
    expect(images.size).toBe(4);
  });

  test("keeps the hotspot inside the compact image", () => {
    for (const keyword of ["default", "crosshair", "grab", "grabbing"]) {
      const [, x, y] = canvasCursor(keyword).match(/\) (\d+) (\d+),/)!;
      expect(Number(x)).toBeLessThan(CURSOR_SIZE);
      expect(Number(y)).toBeLessThan(CURSOR_SIZE);
    }
  });

  test("passes through cursors it does not draw, including the input layer's own images", () => {
    expect(canvasCursor("text")).toBe("text");
    expect(canvasCursor("ew-resize")).toBe("ew-resize");
    const own = 'url("data:image/svg+xml;base64,AAAA") 12 12, auto';
    expect(canvasCursor(own)).toBe(own);
  });
});

/** The vertices of a path written with absolute M and relative v, h, l and z only, which is all these cursors use. */
function vertices(path: string): Array<[number, number]> {
  const tokens = path.match(/[MvhlZz]|-?\d*\.?\d+/g)!;
  const points: Array<[number, number]> = [];
  let [x, y] = [0, 0];
  for (let i = 0; i < tokens.length; ) {
    const command = tokens[i++];
    if (command === "z" || command === "Z") continue;
    const next = () => Number(tokens[i++]);
    if (command === "M") [x, y] = [next(), next()];
    else if (command === "v") y += next();
    else if (command === "h") x += next();
    else if (command === "l") {
      // One `l` may carry several implicit segments; each one is a vertex.
      while (i < tokens.length && !/[MvhlZz]/.test(tokens[i]!)) {
        [x, y] = [x + next(), y + next()];
        points.push([x, y]);
      }
      continue;
    } else throw new Error(`unsupported path command ${command}`);
    points.push([x, y]);
  }
  return points;
}

test("the arrow is a plain pointer with no tail: nothing hangs below its straight edge", () => {
  const svg = decodeURIComponent(canvasCursor("default").match(/url\("data:image\/svg\+xml,([^"]+)"\)/)![1]!);
  const ink = [...svg.matchAll(/<path d="([^"]+)" fill="#000"/g)].map((match) => match[1]!);
  expect(ink).toHaveLength(1);
  const points = vertices(ink[0]!);
  const [tip, bottomOfEdge] = points;
  expect(points).toHaveLength(4);
  expect(Math.max(...points.map(([, y]) => y))).toBe(bottomOfEdge![1]);
  expect(Math.min(...points.map(([, y]) => y))).toBe(tip![1]);
});
