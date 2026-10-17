import {
  array, boolean as b, count as n, id, integer, json, nullable as nil,
  number, object as obj, oneOf as en, text as s,
} from './schema.js';

export const syncState = obj({
  is_syncing: b, active_sources_count: n, queued_sources_count: n, completed_sources_count: n,
  failed_sources_count: n, last_completed_sync_at: nil(integer),
  sources: array(obj({
    source_id: id, harness_id: s, status: en('queued', 'leased', 'running', 'retry_wait', 'complete', 'failed', 'cancelled'),
    reason: s, completed_units: nil(n), total_units: nil(n), diagnostic_code: nil(s), updated_at: integer,
  })),
});
export const evidence = obj({
  id, memory_id: nil(s), candidate_id: nil(s), trajectory_id: nil(s), event_id: nil(s),
  summary: s, excerpt: nil(s), role: nil(s), tool_name: nil(s), harness_id: nil(s), occurred_at: nil(integer),
});
export const candidate = obj({
  id, scope_kind: en('project', 'user_global'), scope_id: nil(s), title: s, body: s,
  labels: array(s), applies_when: nil(s), refs: array(s), status: en('pending', 'approved', 'dismissed'),
  origin: en('scan'), confidence: number, confidence_level: en('high', 'medium', 'low'), created_at: integer,
  reviewed_at: nil(integer), source_trajectory_id: nil(s), relation: en('new', 'adds_detail', 'replaces'),
  target_memory_id: nil(s), writer_harness_id: nil(s), scores: nil(json),
});
const trajectory = obj({
  id, harness_id: s, native_session_id: s, project_id: nil(s), started_at: integer, ended_at: nil(integer),
  outcome: s, coverage: en('complete', 'partial', 'metadata_only', 'unavailable'), title: s, summary: nil(s),
  visible_event_count: n, scan_points: nil(integer), judgement: nil(json), judged_at: nil(integer),
});
const event = obj({
  id, trajectory_id: id, logical_key: s, sequence: integer, occurred_at: integer, event_kind: s,
  role: nil(s), tool_name: nil(s), content_redacted: nil(s), result_summary: nil(s), outcome: nil(s),
  truncated: b, story_role: nil(s), story_role_source: nil(s),
});
export const MEMORY_SCHEMAS = {
  MemoryOverview: obj({
    health: en('ready', 'syncing', 'degraded', 'unavailable'), pending_candidate_count: n, total_stored_bytes: n,
    active_memory_count: n, total_trajectory_count: n, queued_source_count: n, processing_count: n, attention_count: n,
    sync_state: nil(syncState), last_successful_sync_at: nil(integer),
  }),
  MemoryCandidateDetail: obj({ candidate, evidence: array(evidence) }),
  TrajectoryDetail: obj({ events: array(event), trajectory: nil(trajectory), next_cursor: nil(s) }),
};
