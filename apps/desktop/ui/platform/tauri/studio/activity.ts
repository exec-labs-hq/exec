export type StudioCanvasTool =
  | 'canvas_list' | 'canvas_open' | 'canvas_read' | 'canvas_describe'
  | 'canvas_selection' | 'canvas_get_jsx' | 'canvas_screenshot' | 'canvas_render_jsx'
  | 'canvas_create_frame' | 'canvas_update' | 'canvas_set_layout'
  | 'canvas_set_text' | 'canvas_set_fill' | 'canvas_structure'
  | 'canvas_query' | 'canvas_variables' | 'canvas_export_code'
  | 'canvas_models' | 'canvas_generate_image' | 'canvas_generation_status'
  | 'canvas_tools' | 'canvas_tool_schema' | 'canvas_call' | 'canvas_apply'
  | 'canvas_media_probe' | 'canvas_media_frame'
  | 'canvas_timeline_read' | 'canvas_timeline_edit' | 'canvas_generate_audio'
  | 'canvas_media_transcribe' | 'canvas_motion_write' | 'canvas_motion_blocks'
  | 'canvas_motion_check' | 'canvas_timeline_look' | 'canvas_render_start'
  | 'canvas_render_status' | 'canvas_render_cancel';

export interface StudioRunActivityEvent {
  projectId: string;
  runId: string;
  callId: string;
  tool: StudioCanvasTool;
  effect: 'read' | 'write' | 'external';
  state: 'started' | 'finished';
}

export interface StudioGenerationEvent {
  projectId: string;
  generationId: string;
  state: 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
  done: number;
  total: number;
  model: string;
  runId?: string;
}
