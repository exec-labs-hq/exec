/** Local settings that govern Memory's lesson-writing workflow. */

export interface MemoryWriterRouteCandidate {
  interface_mode: 'managed' | 'terminal';
  harness_id: string;
  model_id: string | null;
  model_effort: string | null;
}

export interface MemorySettings {
  version: number;
  agent_session_write_cap: number;
  lessons_per_day: number;
  writer_route: {
    candidates: MemoryWriterRouteCandidate[];
  };
}

export interface MemorySettingsPatch {
  agent_session_write_cap?: number;
  lessons_per_day?: number;
  writer_route?: MemorySettings['writer_route'];
}
