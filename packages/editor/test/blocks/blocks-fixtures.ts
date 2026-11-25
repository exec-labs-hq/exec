import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import {
  buildExecKitSource,
  buildTimelinePlan,
  compile,
  utf8ByteLength,
  type CompileResult,
  type ParamDef,
  type ParamValue,
  type TimelineBrand,
} from '../../src/index.js';
import { FakeTimeline } from '../motion/fake-timeline.js';

export interface ExpectedBlockSpec {
  readonly id: string;
  readonly family: 'title' | 'lower-third' | 'data' | 'brand' | 'ui' | 'transition' | 'background' | 'overlay';
  readonly defaultMs: number;
  readonly params: readonly string[];
}

export const EXPECTED_BLOCKS: readonly ExpectedBlockSpec[] = [
  { id: 'title-kinetic', family: 'title', defaultMs: 3000, params: ['text', 'color', 'accent', 'size', 'align', 'stagger'] },
  { id: 'title-stack', family: 'title', defaultMs: 3500, params: ['lines', 'color', 'accent'] },
  { id: 'lower-third-bar', family: 'lower-third', defaultMs: 4000, params: ['name', 'role', 'accent', 'side'] },
  { id: 'stat-countup', family: 'data', defaultMs: 3000, params: ['value', 'prefix', 'suffix', 'label', 'decimals', 'color'] },
  { id: 'bar-chart', family: 'data', defaultMs: 4000, params: ['title', 'data', 'color', 'max'] },
  { id: 'quote-card', family: 'brand', defaultMs: 5000, params: ['quote', 'author', 'accent'] },
  { id: 'logo-sting', family: 'brand', defaultMs: 2500, params: ['logo', 'bg', 'accent'] },
  { id: 'end-card', family: 'brand', defaultMs: 4000, params: ['headline', 'cta', 'url', 'logo'] },
  { id: 'ui-demo', family: 'ui', defaultMs: 8000, params: ['frame', 'steps', 'cursor', 'zoom'] },
  { id: 'callout-ring', family: 'ui', defaultMs: 3000, params: ['x', 'y', 'w', 'h', 'label'] },
  { id: 'transition-wipe-bar', family: 'transition', defaultMs: 600, params: ['color', 'direction'] },
  { id: 'progress-bar', family: 'overlay', defaultMs: 5000, params: ['color', 'position'] },
  { id: 'bg-mesh', family: 'background', defaultMs: 6000, params: ['bg', 'accent', 'warm', 'grid', 'drift'] },
  { id: 'bg-night', family: 'background', defaultMs: 6000, params: ['bg', 'accent', 'glow2', 'grid'] },
  { id: 'card-prompt', family: 'ui', defaultMs: 7000, params: ['prompt', 'title', 'lines', 'accent'] },
  { id: 'graph-flow', family: 'ui', defaultMs: 8000, params: ['hub', 'nodes', 'accent'] },
  { id: 'chat-thread', family: 'ui', defaultMs: 10000, params: ['title', 'messages', 'accent'] },
  { id: 'interface-showcase', family: 'ui', defaultMs: 5500, params: ['headline', 'kicker', 'detail', 'product', 'metric', 'activities', 'accent'] },
  { id: 'flight-path', family: 'overlay', defaultMs: 6000, params: ['origin', 'destination', 'caption', 'distance', 'arrival', 'arc', 'accent'] },
  { id: 'glass-shard-title', family: 'title', defaultMs: 9000, params: ['headline', 'accent', 'color', 'bg', 'shard_count', 'seed', 'fly_in', 'fly_out', 'stagger', 'tumble'] },
  { id: 'aurora-curtain', family: 'background', defaultMs: 2000, params: ['bg', 'base', 'accent', 'tips', 'intensity', 'curtains', 'speed', 'waviness', 'ray_detail', 'height', 'seed'] },
];

export const TEST_HASH_BLOCK = '7777777777777777777777777777777777777777';
export const TEST_HASH_FONT = '8888888888888888888888888888888888888888';

export const TEST_BRAND: TimelineBrand = {
  colors: {
    primary: '#0ea5e9',
    accent: '#e11d48',
    text: '#f1f5f9',
    bg: '#090d16',
  },
  fonts: [{ family: 'Space Grotesk', hash: TEST_HASH_FONT, ext: 'woff2' }],
};

export function makeAlternateParamValue(def: ParamDef): ParamValue {
  if (def.key === 'steps') {
    return JSON.stringify([
      { t: 0.2, do: 'move', to: { x: 160, y: 110 }, dur: 0.35 },
      { t: 0.7, do: 'click', on: { x: 160, y: 110 } },
    ]);
  }
  if (def.key === 'data') return 'Core:35\nStudio:82\nCloud:128';
  if (def.key === 'lines') return 'SHIP WEEKLY\nSTAY SHARP';
  if (def.type === 'image') {
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  }
  if (def.type === 'color') {
    return String(def.default).toLowerCase() === '#10b981' ? '#d946ef' : '#10b981';
  }
  if (def.type === 'enum') {
    const opts = def.options ?? [];
    const alt = opts.find((opt) => opt !== def.default);
    if (!alt) throw new Error(`Enum param "${def.key}" needs at least 2 options`);
    return alt;
  }
  if (def.type === 'bool') return !def.default;
  if (def.type === 'number') {
    const cur = Number(def.default);
    const min = def.min ?? -1000;
    const max = def.max ?? 1000;
    let candidate = cur === 0 ? 50 : cur < 1 ? Number((cur + 0.06).toFixed(2)) : Math.round(cur * 1.25 + 2);
    if (candidate > max) candidate = min + (max - min) * 0.5;
    if (candidate < min) candidate = min;
    if (candidate === cur) candidate = cur + 1 <= max ? cur + 1 : min;
    return candidate;
  }
  return `Custom_${def.key}_Value`;
}

export function compileBlockOnTimeline(args: {
  blockId: string;
  html: string;
  paramDefs: ParamDef[];
  params: Record<string, ParamValue>;
  width: number;
  height: number;
  durF?: number;
  brand?: TimelineBrand;
}): CompileResult {
  const fps = 30;
  const durF = args.durF ?? 90;
  const plan = buildTimelinePlan(
    {
      settings: { width: args.width, height: args.height, fps },
      tracks: [{ id: 'trk_m1', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 }],
      clips: [
        {
          id: 'mot_blk',
          type: 'motion',
          track: 'trk_m1',
          start: 0,
          dur: durF,
          blockId: args.blockId,
          source: { hash: TEST_HASH_BLOCK, ext: 'html', bytes: utf8ByteLength(args.html) },
          revision: 1,
          params: args.params,
          paramDefs: args.paramDefs,
          assets: {},
          scope: 'overlay',
        },
      ],
    },
    { brand: args.brand },
  );
  return compile(plan, {
    mode: 'preview',
    motionFragments: { [TEST_HASH_BLOCK]: args.html },
    resolveMedia: (src) => `/media/${src.hash}.${src.ext}`,
    resolveVendor: (name) =>
      `/studio/video/${name === 'kit' ? 'exec-kit.iife.js' : name === 'gsap' ? 'gsap.min.js' : 'hf-runtime.iife.js'}`,
  });
}

export function runCompiledMotionInDom(compiledHtml: string, seekSec = 0.5): {
  hostHtml: string;
  timelineRegistered: boolean;
} {
  const { window, document } = parseHTML(compiledHtml);
  const gsapStub = {
    timeline: () => new FakeTimeline(),
    set: (target: Record<string, unknown>, vars: Record<string, unknown>) => {
      if (!target || typeof target !== 'object') return;
      const style = target.style as Record<string, unknown> | undefined;
      if (style && typeof style === 'object') {
        if ('opacity' in vars) style.opacity = String(vars.opacity);
      }
    },
  };
  Object.assign(window, {
    window,
    document,
    globalThis: window,
    gsap: gsapStub,
    __timelines: {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  });
  vm.runInNewContext(buildExecKitSource(), window as unknown as vm.Context);

  const varsMatch =
    /window\.__hfVariablesByComp\s*=\s*Object\.assign\(\{\},\s*window\.__hfVariablesByComp\s*\|\|\s*\{\},\s*\{[\s\S]*?\}\);/u.exec(
      compiledHtml,
    );
  if (varsMatch) vm.runInNewContext(varsMatch[0], window as unknown as vm.Context);

  const motionMatch = /\/\*__exec_motion:(m_[A-Za-z0-9_-]+)__\*\/([\s\S]*?)\/\*__exec_motion_end__\*\//u.exec(compiledHtml);
  if (!motionMatch) return { hostHtml: '', timelineRegistered: false };
  vm.runInNewContext(motionMatch[2]!, window as unknown as vm.Context);

  const compId = motionMatch[1]!;
  const timelines = (window as unknown as { __timelines?: Record<string, FakeTimeline> }).__timelines;
  const tl = timelines?.[compId];
  if (tl) tl.seek(seekSec);
  const hostEl = document.getElementById(compId);
  return {
    hostHtml: hostEl ? hostEl.outerHTML : '',
    timelineRegistered: Boolean(tl),
  };
}
