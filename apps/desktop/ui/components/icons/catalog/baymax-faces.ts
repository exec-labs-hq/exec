import { createElement, type SVGProps } from 'react';
import type { IconType } from '@astryxdesign/core/Icon';

import { VoiceModeGlyph } from './workspace.js';

/** Head and eye proportions for one face, on the same 24 unit grid as the "Talk to Baymax" glyph. */
interface Face {
  /** Half width and half height of the pill head, and its corner radius. */
  w: number;
  h: number;
  r: number;
  /** Eye radii and how far each eye sits from the centre. */
  rx: number;
  ry: number;
  dx: number;
  /** Half thickness of the bridge joining the eyes. */
  b: number;
}

const pill = ({ w, h, r }: Face): string =>
  `M${12 - w + r} ${12 - h}H${12 + w - r}A${r} ${r} 0 0 1 ${12 + w} ${12 - h + r}V${12 + h - r}`
  + `A${r} ${r} 0 0 1 ${12 + w - r} ${12 + h}H${12 - w + r}A${r} ${r} 0 0 1 ${12 - w} ${12 + h - r}`
  + `V${12 - h + r}A${r} ${r} 0 0 1 ${12 - w + r} ${12 - h}Z`;

const eye = (cx: number, { rx, ry }: Face): string =>
  `M${cx - rx} 12A${rx} ${ry} 0 1 0 ${cx + rx} 12A${rx} ${ry} 0 1 0 ${cx - rx} 12Z`;

const bridge = (face: Face): string => {
  const x1 = 12 - face.dx + face.rx;
  const x2 = 12 + face.dx - face.rx;
  return `M${x1} ${12 - face.b}H${x2}V${12 + face.b}H${x1}Z`;
};

function faceGlyph(face: Face): IconType {
  const d = `${pill(face)}${eye(12 - face.dx, face)}${eye(12 + face.dx, face)}${bridge(face)}`;
  return (props: SVGProps<SVGSVGElement>) =>
    createElement(
      'svg',
      { viewBox: '0 0 24 24', fill: 'currentColor', ...props },
      createElement('path', { fillRule: 'evenodd', clipRule: 'evenodd', d }),
    );
}

const WIDE = { w: 11, h: 8, r: 8 };

/**
 * One Baymax face per voice, so each voice has its own look while staying clearly the same character.
 * Keyed by the voice id the app stores. The default voice wears the original "Talk to Baymax" face.
 */
export const VOICE_FACES: Readonly<Record<string, IconType>> = {
  Puck: VoiceModeGlyph,
  Achird: faceGlyph({ ...WIDE, rx: 1.3, ry: 1.3, dx: 3, b: 0.5 }),
  Zephyr: faceGlyph({ ...WIDE, rx: 2.2, ry: 2.2, dx: 4.6, b: 0.7 }),
  Aoede: faceGlyph({ w: 9, h: 9, r: 6, rx: 1.6, ry: 1.6, dx: 3.6, b: 0.6 }),
  Kore: faceGlyph({ w: 10, h: 8, r: 8, rx: 1.4, ry: 2.2, dx: 3.4, b: 0.5 }),
  Fenrir: faceGlyph({ ...WIDE, rx: 2, ry: 2.4, dx: 5.2, b: 0.5 }),
  Leda: faceGlyph({ w: 10, h: 7, r: 7, rx: 1.8, ry: 1.8, dx: 3.8, b: 0.5 }),
  Charon: faceGlyph({ w: 11, h: 7, r: 7, rx: 1.8, ry: 0.9, dx: 4.4, b: 0.5 }),
  Sulafat: faceGlyph({ w: 9, h: 8, r: 8, rx: 1.4, ry: 1.4, dx: 3.2, b: 0.4 }),
  Vindemiatrix: faceGlyph({ ...WIDE, rx: 1.5, ry: 2.8, dx: 4, b: 0.6 }),
};
