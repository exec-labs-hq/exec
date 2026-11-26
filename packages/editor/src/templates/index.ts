import { AGENT_RELAY_TEMPLATE } from './agent-relay/definition.js';
import { LIGHT_TEMPLATES } from './library-light.js';
import { NIGHT_TEMPLATES } from './library-night.js';
import type { TemplateDefinition, TemplateMeta } from './types.js';

export { renderTemplateGuide } from './guide.js';
export { parseMotionGuide, type MotionGuide, type MotionGuideAsset, type MotionGuideDemo, type MotionGuideStage } from './import-motion-guide.js';
export { buildTemplateTimeline } from './timeline.js';
export { buildTemplateOps, TEMPLATE_MUSIC_TRACK, TEMPLATE_TRACKS } from './build.js';
export type {
  TemplateDefinition,
  TemplateMeta,
  TemplateMusic,
  TemplateOp,
  TemplateScene,
  TemplateTrack,
} from './types.js';

const ALL: readonly TemplateDefinition[] = [...LIGHT_TEMPLATES, ...NIGHT_TEMPLATES, AGENT_RELAY_TEMPLATE];

export function listTemplates(): TemplateMeta[] {
  return ALL.map(({ scenes: _scenes, ...meta }) => meta);
}

export function getTemplate(id: string): TemplateDefinition | undefined {
  return ALL.find((t) => t.id === id);
}
