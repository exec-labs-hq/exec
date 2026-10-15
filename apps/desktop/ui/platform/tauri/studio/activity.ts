export type StudioCanvasTool =
  | 'canvas_list' | 'canvas_open' | 'canvas_read' | 'canvas_describe'
  | 'canvas_get_jsx' | 'canvas_screenshot' | 'canvas_render_jsx'
  | 'canvas_create_frame' | 'canvas_update' | 'canvas_set_layout'
  | 'canvas_set_text' | 'canvas_set_fill' | 'canvas_structure'
  | 'canvas_query' | 'canvas_variables' | 'canvas_export_code'
  | 'canvas_models' | 'canvas_generate_image' | 'canvas_generation_status';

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
