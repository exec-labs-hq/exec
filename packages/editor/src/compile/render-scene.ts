import { SCENE_EASE_CURVES, SCENE_TICKS, type MotionScene, type ScenePose } from '../model/scene.js';
import type { SourceRef } from '../model/types.js';
import { escapeHtmlAttr } from './brand.js';

interface RenderSceneOptions {
  scene: MotionScene;
  compId: string;
  idMap: ReadonlyMap<string, string>;
  width: number;
  height: number;
  duration: number;
  resolveMedia?: ((source: SourceRef, use: 'media') => string) | undefined;
}

function scriptValue(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function transform({ x, y, scale, rotation, opacity }: ScenePose) {
  return { x, y, scale, rotation, opacity };
}

export function renderEditableScene({ scene, compId, idMap, width, height, duration, resolveMedia }: RenderSceneOptions) {
  const sceneScale = Math.min(width / scene.width, height / scene.height);
  const time = (ticks: number) => (duration * ticks) / SCENE_TICKS;
  const markup: string[] = [];
  const commands: string[] = [];
  const comp = scriptValue(compId);
  commands.push(`const sceneTl = window.__timelines[${comp}] || gsap.timeline({ paused: true });`);
  for (const [index, layer] of scene.layers.entries()) {
    const id = layer.kind === 'element' ? idMap.get(layer.anchor) : `${compId}--exec-layer-${layer.id}`;
    if (!id) continue;
    if (layer.kind !== 'element') {
      const position = `position:absolute;left:${layer.x}px;top:${layer.y}px;width:${layer.width}px;height:${layer.height}px;visibility:hidden;overflow:hidden;box-sizing:border-box;`;
      const attr = `id="${escapeHtmlAttr(id)}" data-scene-layer="${layer.id}"`;
      if (layer.kind === 'image') {
        const source = resolveMedia?.(layer.source, 'media');
        if (source) markup.push(`<img ${attr} src="${escapeHtmlAttr(source)}" alt="" style="${position}object-fit:contain;">`);
      } else if (layer.kind === 'shape') {
        markup.push(`<div ${attr} style="${position}background-color:${layer.color};"></div>`);
      } else {
        markup.push(`<div ${attr} style="${position}color:${layer.color};font:bold ${layer.fontSize}px/1.15 Arial,sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;">${escapeHtmlAttr(layer.text)}</div>`);
      }
    }

    const node = `sceneLayer${index}`;
    const first = layer.keyframes[0]!;
    const show = time(layer.start);
    const hide = time(layer.end);
    commands.push(`const ${node} = document.getElementById(${scriptValue(id)});`);
    commands.push(`if (${node}) {`);
    const visible = layer.start === 0 ? 'visible' : 'hidden';
    const origin = layer.origin === 'top-left' ? '0% 0%' : '50% 50%';
    commands.push(`gsap.set(${node}, ${scriptValue({ ...transform(first), visibility: visible, transformOrigin: origin })});`);
    if (layer.start !== 0) commands.push(`sceneTl.set(${node}, { visibility: "visible" }, ${show});`);
    if (layer.end !== SCENE_TICKS) commands.push(`sceneTl.set(${node}, { visibility: "hidden" }, ${hide});`);
    let previous = first;
    const interval = hide - show;
    for (const point of layer.keyframes.slice(1)) {
      const start = show + interval * previous.at / SCENE_TICKS;
      const span = interval * (point.at - previous.at) / SCENE_TICKS;
      const from = { ...transform(previous), immediateRender: false };
      const to = { ...transform(point), duration: span, ease: SCENE_EASE_CURVES[point.ease], immediateRender: false };
      commands.push(`sceneTl.fromTo(${node}, ${scriptValue(from)}, ${scriptValue(to)}, ${start});`);
      previous = point;
    }
    commands.push('}');
  }
  commands.push(`sceneTl.to({}, { duration: ${duration} }, 0);`);
  commands.push(`window.__timelines[${comp}] = sceneTl;`);
  return {
    markup: markup.length === 0 ? '' : `<div style="position:absolute;left:50%;top:50%;width:${scene.width}px;height:${scene.height}px;transform:translate(-50%,-50%) scale(${sceneScale});overflow:hidden;">${markup.join('')}</div>`,
    script: `/*__exec_motion:${compId}__*/(function() {\n${commands.join('\n')}\n})();/*__exec_motion_end__*/`,
  };
}
