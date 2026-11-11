import type { Point } from './board.js';

/**
 * Normalized coordinates are fractions of width and height, so a unit step is longer across
 * than down on a wide surface. Anything that must be round or square is computed in "space":
 * x is scaled by the surface's `aspect` (width / height), so one unit is the same distance
 * both ways. `fromSpace` undoes it.
 */
export function toSpace(point: Point, aspect: number): Point {
  return [point[0] * aspect, point[1]];
}

export function fromSpace(point: Point, aspect: number): Point {
  return [point[0] / aspect, point[1]];
}

export const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
export const scale = (a: Point, factor: number): Point => [a[0] * factor, a[1] * factor];
export const length = (a: Point): number => Math.hypot(a[0], a[1]);
export const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

export function unit(a: Point): Point {
  const size = length(a);
  return size === 0 ? [0, 0] : [a[0] / size, a[1] / size];
}

/**
 * The unit normal on one side of a direction, as seen on screen (y grows downward). Moving
 * right, the left side is up and the right side is down.
 */
export function normal(direction: Point, side: 'left' | 'right'): Point {
  const u = unit(direction);
  return side === 'left' ? [u[1], -u[0]] : [-u[1], u[0]];
}
