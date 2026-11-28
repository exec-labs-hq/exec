export type StudioCanvasTool =
  | 'canvas_list' | 'canvas_open' | 'canvas_read' | 'canvas_describe'
  | 'canvas_selection' | 'canvas_get_jsx' | 'canvas_screenshot' | 'canvas_render_jsx'
  | 'canvas_create_frame' | 'canvas_update' | 'canvas_set_layout'
  | 'canvas_set_text' | 'canvas_set_fill' | 'canvas_structure'
  | 'canvas_query' | 'canvas_variables' | 'canvas_export_code'
  | 'canvas_models' | 'canvas_generate_image' | 'canvas_generation_status'
  | 'canvas_tools' | 'canvas_tool_schema' | 'canvas_call' | 'canvas_apply'
  | 'video_open' | 'video_models' | 'video_generation_status' | 'video_timeline_verify' | 'video_media_probe' | 'video_media_frame' | 'video_media_import'
  | 'video_timeline_read' | 'video_timeline_edit' | 'video_generate_audio' | 'video_generate' | 'video_project_package'
  | 'video_media_transcribe' | 'video_motion_write' | 'video_motion_blocks'
  | 'video_motion_check' | 'video_timeline_look' | 'video_render_start'
  | 'video_render_status' | 'video_render_cancel';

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
