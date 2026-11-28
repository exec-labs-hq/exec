import type { StudioCanvasTool, StudioGenerationEvent, StudioRunActivityEvent } from '../../../../platform/tauri/studio/activity.js';

const effects: Record<StudioCanvasTool, StudioRunActivityEvent['effect']> = {
  canvas_list: 'read', canvas_open: 'write', canvas_read: 'read',
  canvas_describe: 'read', canvas_selection: 'read', canvas_get_jsx: 'read',
  canvas_screenshot: 'read', canvas_render_jsx: 'write', canvas_create_frame: 'write',
  canvas_update: 'write', canvas_set_layout: 'write', canvas_set_text: 'write',
  canvas_set_fill: 'write', canvas_structure: 'write', canvas_query: 'read',
  canvas_variables: 'write', canvas_export_code: 'read', canvas_models: 'read',
  canvas_generate_image: 'external', canvas_generation_status: 'read',
  canvas_tools: 'read', canvas_tool_schema: 'read',
  canvas_call: 'read', canvas_apply: 'write',
  video_open: 'write', video_models: 'read', video_timeline_verify: 'read', video_generation_status: 'read', video_media_probe: 'read', video_media_frame: 'write', video_media_import: 'write',
  video_timeline_read: 'read', video_timeline_edit: 'write',
  video_generate_audio: 'external', video_generate: 'external', video_media_transcribe: 'external', video_project_package: 'external',
  video_motion_write: 'write', video_motion_blocks: 'read',
  video_motion_check: 'read', video_timeline_look: 'read',
  video_render_start: 'external', video_render_status: 'read',
  video_render_cancel: 'write',
};
const encoder = new TextEncoder();
const identity = (value: unknown, limit = 512): value is string =>
  typeof value === 'string' && value.length <= limit && value.trim().length > 0
  && encoder.encode(value).byteLength <= limit;
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isRunActivity(value: unknown): value is StudioRunActivityEvent {
  if (!object(value) || Object.keys(value).length !== 6) return false;
  return identity(value.projectId) && identity(value.runId) && identity(value.callId)
    && typeof value.tool === 'string' && Object.hasOwn(effects, value.tool)
    && effects[value.tool as StudioCanvasTool] === value.effect
    && (value.state === 'started' || value.state === 'finished');
}

export function isGeneration(value: unknown): value is StudioGenerationEvent {
  if (!object(value) || Object.keys(value).some(key =>
    !['projectId', 'generationId', 'state', 'done', 'total', 'model', 'runId'].includes(key))) return false;
  return identity(value.projectId) && identity(value.generationId) && identity(value.model, 256)
    && (value.runId === undefined || identity(value.runId))
    && typeof value.state === 'string'
    && ['pending', 'running', 'done', 'failed', 'cancelled'].includes(value.state)
    && Number.isSafeInteger(value.done) && Number.isSafeInteger(value.total)
    && Number(value.done) >= 0 && Number(value.done) <= Number(value.total)
    && Number(value.total) <= 4;
}
