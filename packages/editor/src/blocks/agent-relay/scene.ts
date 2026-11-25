import { SCENE_TICKS } from '../../model/scene.js';
import type { MotionScene, SceneKeyframe, SceneLayer } from '../../model/scene.js';
import type { ParamValue } from '../../model/types.js';
import { RELAY_BOX, RELAY_HEIGHT, RELAY_ORIGIN, RELAY_WIDTH } from './layout.js';

type Anchor = keyof typeof RELAY_BOX;
type FrameSpec = Partial<SceneKeyframe> & Pick<SceneKeyframe, 'at'>;
type ElementLayer = Extract<SceneLayer, { kind: 'element' }>;

const TASK_PARAMS = ['needs_input', 'working', 'completed'];

const TERMINALS = [
  { anchor: 'docs', name: 'Docs terminal', param: 'needs_input' },
  { anchor: 'design', name: 'Design terminal', param: 'working' },
  { anchor: 'verification', name: 'Verification terminal', param: 'completed' },
] as const;

function element(
  anchor: Anchor,
  name: string,
  frames: FrameSpec[] = [{ at: 0 }],
  options: { start?: number; end?: number; textParams?: string[] } = {},
): ElementLayer {
  const start = options.start ?? 0;
  const end = options.end ?? SCENE_TICKS;
  return {
    id: anchor, anchor, name, kind: 'element', ...RELAY_BOX[anchor], start, end,
    ...(anchor === 'board' ? { origin: 'top-left' } : {}),
    ...(options.textParams ? { textParams: options.textParams } : {}),
    keyframes: frames.map(({ at, ...pose }) => ({
      x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ease: 'linear', ...pose,
      // Author in scene ticks so the timed beats are readable together.
      at: Math.round((at - start) * SCENE_TICKS / (end - start)),
    })),
  };
}

function terminalLayers(gather: boolean): SceneLayer[] {
  return TERMINALS.map(({ anchor, name, param }, index) => {
    const box = RELAY_BOX[anchor];
    const dx = RELAY_ORIGIN.x - box.x - box.width / 2;
    const dy = RELAY_ORIGIN.y - box.y - box.height / 2;
    const textParams = [param];
    if (!gather) {
      const start = 700 + index * 1100;
      return element(anchor, name, [
        { at: start, x: dx * 0.57, y: dy * 0.57, scale: 0.83, opacity: 0 },
        { at: start + 3000, ease: 'ease-out' },
      ], { start, textParams });
    }
    const pull = 1500 + index * 1150;
    const end = pull + 2600;
    return element(anchor, name, [
      { at: 0 },
      { at: pull },
      { at: pull + 1800, x: dx * 0.9375, y: dy * 0.9375, scale: 0.2125, ease: 'ease-in-out' },
      { at: end, x: dx, y: dy, scale: 0.16, opacity: 0, ease: 'ease-out' },
    ], { end, textParams });
  });
}

function foreground(phase: ParamValue | undefined): SceneLayer[] {
  if (phase === 'gather') {
    return [
      element('signal', 'Signal', [{ at: 0 }, { at: 6000 }, { at: 7700, scale: 1.18, opacity: 0, ease: 'ease-out' }], { end: 7700 }),
      ...terminalLayers(true),
      element('board', 'Relay board', [
        { at: 6500, y: 18, scale: 0.94, opacity: 0 },
        { at: 9000, ease: 'ease-out' },
      ], { start: 6500, textParams: TASK_PARAMS }),
    ];
  }
  if (phase === 'focus') {
    return [
      element('board', 'Relay board', [{ at: 0 }, { at: 3000 }, { at: 5100, x: -156, scale: 0.81, ease: 'ease-in-out' }], { textParams: TASK_PARAMS }),
      element('detail', 'Review card', [
        { at: 3600, x: 22, opacity: 0 },
        { at: 5700, ease: 'ease-out' },
      ], { start: 3600, textParams: ['needs_input', 'approval'] }),
    ];
  }
  if (phase === 'resolve') {
    return [
      element('board', 'Relay board', [{ at: 0, x: -156, scale: 0.81 }, { at: 4300, x: -156, scale: 0.81 }, { at: 6800, ease: 'ease-in-out' }], { textParams: TASK_PARAMS }),
      element('detail', 'Review card', [{ at: 0 }, { at: 3700 }, { at: 5400, x: 18, opacity: 0, ease: 'ease-in' }], { end: 5400, textParams: ['needs_input', 'approval'] }),
    ];
  }
  return [
    element('signal', 'Signal', [{ at: 5500, scale: 0.74, opacity: 0 }, { at: 7800, ease: 'ease-out' }], { start: 5500 }),
    ...terminalLayers(false),
  ];
}

export function buildAgentRelayScene(params: Readonly<Record<string, ParamValue>>): MotionScene {
  const titleFrames: FrameSpec[] = [{ at: 0, y: 12, opacity: 0 }, { at: 1700, ease: 'ease-out' }];
  return {
    revision: 1,
    width: RELAY_WIDTH,
    height: RELAY_HEIGHT,
    layers: [
      element('header', 'Masthead'),
      element('headline', 'Headline', titleFrames, { textParams: ['headline'] }),
      element('subtitle', 'Subtitle', titleFrames, { textParams: ['subtitle'] }),
      ...foreground(params.phase),
      element('footer', 'Chapter label'),
    ],
  };
}
