import { mcpClientConnection, mcpClientConfig } from './mcp-client-schemas.js';
import { userMcpServersSnapshot } from './user-mcp-schemas.js';
import dtoGoldens from './dto-goldens.json' with { type: 'json' };
import { AUTH_EXEC_SCHEMAS } from './auth-exec-schemas.js';
import { chatProcessing, MEMORY_SCHEMAS, processingStatus, trajectoryPage } from './memory-schemas.js';
import { planFileReadResponse, planReviewListResponse, WORKSPACE_SCHEMAS } from './workspace-schemas.js';
import { array, boolean, count, id, integer, invalid, nullable, object, oneOf, record, text, type Validator } from './schema.js';
import {
  validateStudioHistoryResult, validateStudioOpenResult, validateStudioProjectEditResult,
} from './studio-validators.js';
export {
  validateStudioHistory, validateStudioConflict, validateStudioHistoryResult,
  validateStudioOpenResult, validateStudioProjectEditResult, validateStudioSyncEvent,
  validateStudioHistoryEvent, validateStudioConflictEvent,
} from './studio-validators.js';
import {
  validateStudioExportEstimate, validateStudioExportStart, validateStudioExportStatus,
  validateStudioGenerateAudioStart, validateStudioGeneratedAudioImport, validateStudioGeneratedAudioList,
  validateStudioMediaDefault, validateStudioMediaDeriveStatus, validateStudioMediaLease,
  validateStudioMediaModels, validateStudioMediaTranscribe, validateStudioMotionImportResult,
  validateStudioSceneStill, validateStudioTimelineEditResult,
} from './studio-video-validators.js';
export {
  validateStudioDerivedEvent, validateStudioExportEstimate, validateStudioExportEvent,
  validateStudioExportStart, validateStudioExportStatus, validateStudioGenerateAudioStart,
  validateStudioGeneratedAudioImport, validateStudioGeneratedAudioList, validateStudioMediaDefault,
  validateStudioMediaDeriveStatus, validateStudioMediaLease, validateStudioMediaModels,
  validateStudioMediaTranscribe, validateStudioMotionImportResult, validateStudioPlayerPlayheadEvent,
  validateStudioTimelineEditResult,
} from './studio-video-validators.js';

export type GoldenKey = keyof typeof dtoGoldens;
export const DTO_SCHEMAS: Record<GoldenKey, Validator> = {
  ...AUTH_EXEC_SCHEMAS, ...WORKSPACE_SCHEMAS, ...MEMORY_SCHEMAS,
  UserMcpServersSnapshot: userMcpServersSnapshot,
};
export function validateGoldenShape(key: GoldenKey, value: unknown): void {
  DTO_SCHEMAS[key](value, key);
}

const sshHostCapabilities = object({
  sandboxAvailable: boolean, computerUseOptIn: boolean, computerUseReady: boolean,
  browserReady: boolean, studioReady: boolean, mediaReady: boolean,
}, { sandboxProfile: nullable(text), computerUseConsentConfirmed: boolean });
const sshHostSummary = object({
  id, label: text, hostname: text, username: text, port: count,
  authMethod: oneOf('agent', 'identity_file', 'ssh_config'),
  state: oneOf('unverified', 'verifying', 'bootstrapping', 'connected', 'reconnecting', 'disconnected', 'fingerprint_changed', 'runner_revoked', 'runner_identity_changed', 'revoking', 'incompatible_version'),
}, {
  identityFile: nullable(text), sshConfigAlias: nullable(text), fingerprint: nullable(text),
  fingerprintAlgorithm: nullable(text), runnerInstanceId: nullable(text), runnerVersion: nullable(text),
  enrollmentId: nullable(text), defaultProjectsDir: nullable(text), statusMessage: nullable(text),
  lastConnectedAtMs: nullable(integer), capabilities: sshHostCapabilities,
  pendingConsentRevoke: boolean, revocationPendingAtMs: integer,
});
const sshHostsSnapshot = object({ revision: count, hosts: array(sshHostSummary) });
const sshConfigList = object({
  entries: array(object({ alias: id, hostname: text }, { username: nullable(text), port: nullable(count), identityFile: nullable(text) })),
});
const sshProbeResult = object({
  hostname: text, resolvedHostname: text, port: count, username: text, fingerprint: text, algorithm: text,
  knownHostStatus: oneOf('known', 'unknown', 'changed'),
}, { previousFingerprint: nullable(text) });
const hostBrowseResult = object({
  path: text, parentPath: nullable(text), homePath: text,
  entries: array(object({ name: text, path: text, isDir: boolean }, { isGitRepo: boolean })),
}, { truncated: boolean });

const VOICES = ['Puck', 'Achird', 'Zephyr', 'Aoede', 'Kore', 'Fenrir', 'Leda', 'Charon', 'Sulafat', 'Vindemiatrix'] as const;
const permissionState = oneOf('granted', 'not_granted', 'unknown');
const permissionSnapshot = object({
  platform: oneOf('macos', 'unsupported', 'unknown'), accessibility: permissionState,
  screenRecording: permissionState, microphone: permissionState, inputMonitoring: permissionState,
});
const bcp47Language: Validator = (v, p) => {
  text(v, p);
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(v as string)) invalid(p, 'BCP-47 language tag');
};
const voiceSettingsView = object({
  preferences: object({
    enabled: boolean, talkKeys: oneOf('left_option', 'right_option'), screenTool: oneOf('pencil', 'area'),
    voice: nullable(oneOf(...VOICES)), spokenReplies: boolean, wakeWord: boolean, dictation: boolean,
    dictateKey: oneOf('left_control', 'right_control'), dictationLanguage: nullable(bcp47Language), dictationSounds: boolean,
  }),
  active: boolean, voices: array(oneOf(...VOICES)),
  wakeStatus: nullable(oneOf('unsupported', 'off', 'preparing', 'listening', 'unavailable', 'needs_microphone')),
});
const voiceHistoryCursor = object({ createdAt: integer, id });
const voiceHistoryPage = object({
  entries: array(object({
    id, kind: oneOf('voice', 'dictation'), text, createdAt: integer, appName: nullable(text),
  })),
  nextCursor: nullable(voiceHistoryCursor), apps: nullable(array(text)), enabled: boolean,
});
const onboardingRefusalReason = oneOf('signed_out', 'not_onboarding', 'disabled', 'microphone_permission', 'unavailable');
const literalTrue: Validator = (v, p) => { if (v !== true) invalid(p, 'true'); };
const onboardingGestureResult = (allowScreenContext: boolean): Validator => (v, p) => {
  object(
    { accepted: boolean },
    { reason: onboardingRefusalReason, ...(allowScreenContext ? { screenContextShared: literalTrue } : {}) },
  )(v, p);
  const rec = record(v, p);
  if (rec.accepted === true && Object.hasOwn(rec, 'reason')) invalid(`${p}.reason`, 'omitted when accepted is true');
  if (rec.accepted === false && !Object.hasOwn(rec, 'reason')) invalid(`${p}.reason`, 'required when accepted is false');
  if (rec.accepted === false && Object.hasOwn(rec, 'screenContextShared')) {
    invalid(`${p}.screenContextShared`, 'omitted when accepted is false');
  }
};

export function validateCommandResponse(command: string, result: unknown): void {
  switch (command) {
    case 'mcp_client_list': array(mcpClientConnection)(result, command); return;
    case 'mcp_client_create': mcpClientConnection(result, command); return;
    case 'mcp_client_config': mcpClientConfig(result, command); return;
    case 'user_mcp_server_list':
    case 'user_mcp_server_upsert':
    case 'user_mcp_server_remove':
    case 'user_mcp_server_reset':
      validateGoldenShape('UserMcpServersSnapshot', result);
      return;
    case 'sync_clerk_session':
    case 'sync_oss_session':
      validateGoldenShape('ClerkSessionReceipt', result);
      return;
    case 'clerk_fapi_request':
      validateGoldenShape('ClerkFapiResponse', result);
      return;
    case 'loop_list':
      if (!Array.isArray(result)) throw new Error('loop_list must return an array');
      for (const item of result) validateGoldenShape('LoopSummary', item);
      return;
    case 'loop_get':
      validateGoldenShape('LoopRunListPage', record(result, command).runs);
      return;
    case 'loop_run_list':
      validateGoldenShape('LoopRunListPage', result);
      return;
    case 'loop_run_get':
      validateGoldenShape('LoopRunDetail', result);
      return;
    case 'plan_board_list':
      validateGoldenShape('PlanBoardSnapshot', result);
      return;
    case 'plan_file_read':
      planFileReadResponse(result, command);
      return;
    case 'review_workspace_list':
      validateGoldenShape('WorkspaceReviewSnapshot', result);
      return;
    case 'review_plan_list':
      planReviewListResponse(result, command);
      return;
    case 'memory_overview':
      validateGoldenShape('MemoryOverview', result);
      return;
    case 'memory_candidate_get':
      validateGoldenShape('MemoryCandidateDetail', result);
      return;
    case 'memory_trajectory_get':
      validateGoldenShape('TrajectoryDetail', result);
      return;
    case 'memory_trajectory_list':
      trajectoryPage(result, command);
      return;
    case 'memory_processing_status':
      processingStatus(result, command);
      return;
    case 'memory_chat_processing':
      array(chatProcessing)(result, command);
      return;
    case 'memory_trajectory_process':
    case 'memory_trajectory_skip':
      chatProcessing(result, command);
      return;
    case 'orchestration_get_thread':
      if (result !== null) {
        validateGoldenShape('OrchestrationThreadContext', result);
      }
      return;
    case 'exec_list_notifications':
      array(DTO_SCHEMAS.NotificationRecord)(result, command);
      return;
    case 'exec_notification_summary':
      validateGoldenShape('NotificationSummary', result);
      return;
    case 'coding_harness_usage_report':
      validateGoldenShape('UsageReport', result);
      return;
    case 'studio_project_open':
      validateStudioOpenResult(result);
      return;
    case 'studio_sync_push':
      validateStudioHistoryResult(result, false);
      return;
    case 'studio_undo':
    case 'studio_redo':
      validateStudioHistoryResult(result, true);
      return;
    case 'studio_project_edit':
      validateStudioProjectEditResult(result);
      return;
    case 'studio_motion_import':
      validateStudioMotionImportResult(result, command);
      return;
    case 'studio_timeline_edit':
      validateStudioTimelineEditResult(result, command);
      return;
    case 'studio_scene_still':
      validateStudioSceneStill(result, command);
      return;
    case 'studio_export_estimate':
      validateStudioExportEstimate(result, command);
      return;
    case 'studio_export_start':
      validateStudioExportStart(result, command);
      return;
    case 'studio_export_status':
      validateStudioExportStatus(result, command);
      return;
    case 'studio_generate_audio':
      validateStudioGenerateAudioStart(result, command);
      return;
    case 'studio_generated_audio_list':
      validateStudioGeneratedAudioList(result, command);
      return;
    case 'studio_generated_audio_import':
      validateStudioGeneratedAudioImport(result, command);
      return;
    case 'studio_media_transcribe':
      validateStudioMediaTranscribe(result, command);
      return;
    case 'studio_media_models':
      validateStudioMediaModels(result, command);
      return;
    case 'studio_media_default':
    case 'studio_media_default_set':
      validateStudioMediaDefault(result, command);
      return;
    case 'studio_media_derive_status':
      validateStudioMediaDeriveStatus(result, command);
      return;
    case 'studio_media_lease':
      validateStudioMediaLease(result, command);
      return;
    case 'studio_export_cancel':
    case 'studio_export_reveal':
    case 'studio_generation_chips':
    case 'studio_project_close':
    case 'studio_viewport_report':
    case 'studio_selection_report':
      object({})(result, command);
      return;
    case 'diagnostics_export':
      object({ fileName: text, issueUrl: text })(result, command); return;
    case 'metrics_enabled':
    case 'set_metrics_enabled':
      object({ enabled: boolean, lockedByEnvironment: boolean })(result, command);
      return;
    case 'ssh_hosts_list':
    case 'ssh_hosts_connect':
    case 'ssh_hosts_update':
    case 'ssh_hosts_disconnect':
    case 'ssh_hosts_remove':
      sshHostsSnapshot(result, command);
      return;
    case 'ssh_hosts_config_list':
      sshConfigList(result, command);
      return;
    case 'ssh_hosts_probe':
      sshProbeResult(result, command);
      return;
    case 'ssh_hosts_browse_dir':
    case 'browse_host_dir':
      hostBrowseResult(result, command);
      return;
    case 'permission_status':
    case 'request_permission_setup':
      permissionSnapshot(result, command);
      return;
    case 'voice_settings_get':
    case 'voice_settings_set':
      voiceSettingsView(result, command);
      return;
    case 'voice_history_list': voiceHistoryPage(result, command); return;
    case 'voice_history_status': object({ enabled: boolean, hasEntries: boolean })(result, command); return;
    case 'onboarding_voice_gesture': onboardingGestureResult(true)(result, command); return;
    case 'onboarding_dictation_gesture': onboardingGestureResult(false)(result, command); return;
    case 'onboarding_state_get':
    case 'onboarding_state_mark_done': object({ completed: boolean })(result, command); return;
    default: return;
  }
}
