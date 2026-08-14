//! Desktop-owned lifecycle and command boundary for the Harness Host.
//!
//! The TypeScript host owns vendor SDKs and protocols, but it never receives
//! Tauri authority. This module starts it lazily, retains process ownership in
//! Rust, and exposes only typed, bounded operations to the renderer.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

use crate::operation::process::ChildProcessRegistry;
use crate::reliability::ServiceError;
use crate::store::artifacts::{
    ArtifactStore, FinalizeStagingRequest, NewArtifactIngest, MAX_ARTIFACT_BYTES,
};
use crate::store::conversations::{
    ConversationListPage, HarnessDisplayLabel, CONVERSATION_PAGE_LIMIT,
};
use crate::store::ledger::{
    AppendItem, BeginUserTurn, BindNativeSession, ContentOrigin, ConversationBinding,
    ConversationState, ItemKind, ItemSource, LedgerError, LedgerItem, LedgerTurn,
    NewConversationBinding, NewTurn, TurnTerminalState,
};
use crate::store::{Store, ThreadKind};
use crate::work::WorkService;

use super::bridge::{
    resolve_core_root, EventObserver, HarnessHostBridge, HarnessHostLaunchConfig, ObserveError,
    RequestError,
};
use super::commit_health::{CommitHealthMonitor, StorageHealth};
use super::deadlines;
use super::diagnostics::{TranscriptDiagnosticCounters, TranscriptDiagnosticSnapshot};
use super::protocol::{
    AcknowledgedResult, ConfigurationProbeRequest, ConfigurationProbeResult,
    HarnessConfigurationTargetKind, HarnessEventEnvelope, HarnessId, HarnessModel, HarnessRequest,
    HarnessResponse, InventoryRefreshRequest, InventoryResult, ModelsListRequest, ModelsListResult,
    SessionCloseRequest, SessionCreateRequest, SessionCreateRequestTranscriptProtocol,
    SessionInterruptRequest, SessionInvokeCommandRequest, SessionReadyResult,
    SessionReconcileRequest, SessionReconcileRequestReason, SessionRespondRequest,
    SessionResumeRequest, SessionResumeRequestTranscriptProtocol, SessionSendRequest,
    StringUnknownRecord,
};

// Capability lifetime exceeds the longest owned batch task plus final fsync
// and commit. The token remains single-use, path-scoped, and byte-bound.
const ARTIFACT_GRANT_TTL_SECONDS: i64 = 20 * 60;

/// Renderer event carrying a validated, sequence-checked visible harness event.
pub const HARNESS_EVENT: &str = "harness:event";
/// A sequence gap requires an authoritative snapshot reload for this chat.
/// Safe turn-scoped notice used to preserve visible output and suppress success.
pub const HARNESS_PERSISTENCE_FAILURE: &str = "harness:persistence-failure";
pub const HARNESS_STORAGE_HEALTH: &str = "harness:storage-health";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HarnessPersistenceFailure {
    conversation_id: String,
    exec_turn_id: Option<String>,
    category: &'static str,
    scope: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HarnessStorageHealth {
    state: &'static str,
}

/// The durable projection a thread needs on first paint or after a reconnect.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessConversationSnapshot {
    pub binding: ConversationBinding,
    pub items: Vec<LedgerItem>,
    pub turns: Vec<LedgerTurn>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessArtifactRange {
    pub artifact_id: String,
    pub offset: u64,
    pub byte_count: u64,
    pub total_bytes: u64,
    pub data_base64: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessContentBlockPage {
    pub blocks: Vec<crate::store::ledger::LedgerContentBlock>,
    pub has_more: bool,
}

/// The one persisted conversation a worktree restores on entry.
///
/// The timeline intentionally travels with the binding so the renderer can
/// render durable history before it asks the native harness to reconnect.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessThreadRestore {
    pub conversation: Option<HarnessConversationSnapshot>,
}

enum RuntimeState {
    Vacant,
    Starting,
    Running {
        user_id: String,
        bridge: Arc<HarnessHostBridge>,
    },
}

/// One lazily-started host process for this desktop lifetime.
///
/// Starting a host entails a bounded native process handshake, so it happens on
/// a blocking worker rather than Tauri's event loop. The condition variable
/// makes concurrent Settings and composer requests share that one start rather
/// than race to launch two processes.
pub struct HarnessHostRuntime {
    state: Mutex<RuntimeState>,
    started: Condvar,
    store: Arc<Store>,
    artifacts: Arc<ArtifactStore>,
    artifact_recovery_complete: Arc<Mutex<bool>>,
    artifact_recovery_gate: Arc<Mutex<()>>,
    commit_health: Arc<CommitHealthMonitor>,
    health_supervisor_generation: Arc<AtomicU64>,
    diagnostics: Arc<TranscriptDiagnosticCounters>,
}

impl HarnessHostRuntime {
    pub fn new(store: Arc<Store>, artifact_root: PathBuf) -> Self {
        Self {
            state: Mutex::new(RuntimeState::Vacant),
            started: Condvar::new(),
            store,
            artifacts: Arc::new(ArtifactStore::new(artifact_root)),
            artifact_recovery_complete: Arc::new(Mutex::new(false)),
            artifact_recovery_gate: Arc::new(Mutex::new(())),
            commit_health: Arc::new(CommitHealthMonitor::new()),
            health_supervisor_generation: Arc::new(AtomicU64::new(0)),
            diagnostics: Arc::new(TranscriptDiagnosticCounters::default()),
        }
    }

    fn bridge(&self, app: &AppHandle, user_id: &str) -> Result<Arc<HarnessHostBridge>, String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Harness Host is unavailable.".to_string())?;
        loop {
            match &*state {
                RuntimeState::Running {
                    user_id: running_user_id,
                    bridge,
                } if running_user_id == user_id => return Ok(bridge.clone()),
                RuntimeState::Running { .. } => {
                    // A desktop host is scoped to its authenticated user because
                    // executable overrides are user-local. Tear it down before
                    // starting the next user's process so no configuration can
                    // cross an account boundary.
                    let stale = match std::mem::replace(&mut *state, RuntimeState::Vacant) {
                        RuntimeState::Running { bridge, .. } => bridge,
                        _ => unreachable!("matched Running state"),
                    };
                    drop(state);
                    stale.shutdown();
                    return self.bridge(app, user_id);
                }
                RuntimeState::Starting => {
                    // Bounded: an unbounded wait here makes this caller's fate
                    // depend entirely on another caller's spawn, with no bound of
                    // its own. The start it waits on is itself bounded by the
                    // handshake, so exceeding this means that start is wedged.
                    let (next, outcome) = self
                        .started
                        .wait_timeout(state, deadlines::HARNESS_START_WAIT_BOUND)
                        .map_err(|_| "Harness Host is unavailable.".to_string())?;
                    if outcome.timed_out() && matches!(&*next, RuntimeState::Starting) {
                        return Err("Coding agents are still starting.".to_string());
                    }
                    state = next;
                }
                RuntimeState::Vacant => {
                    *state = RuntimeState::Starting;
                    break;
                }
            }
        }
        drop(state);

        let result = (|| {
            self.ensure_artifact_recovery()?;
            let core_root = resolve_core_root()?;
            let executable_paths = self.store.harness_executable_paths(user_id)?;
            let mut sensitive_environment = std::collections::HashMap::new();
            if let Ok(Some(api_key)) = harness_api_key(user_id, "claude_code") {
                sensitive_environment.insert("EXEC_HARNESS_CLAUDE_API_KEY".into(), api_key);
            }
            let observer: Arc<dyn EventObserver> = Arc::new(DesktopEventObserver {
                app: app.clone(),
                store: self.store.clone(),
                artifacts: self.artifacts.clone(),
                artifact_recovery_complete: self.artifact_recovery_complete.clone(),
                artifact_recovery_gate: self.artifact_recovery_gate.clone(),
                commit_health: self.commit_health.clone(),
                diagnostics: self.diagnostics.clone(),
                user_id: user_id.to_owned(),
            });
            HarnessHostBridge::spawn(
                &core_root,
                ChildProcessRegistry::global(),
                observer,
                HarnessHostLaunchConfig {
                    executable_paths,
                    sensitive_environment,
                },
            )
            .map(Arc::new)
        })();

        if let Ok(bridge) = &result {
            self.start_health_supervisor(app.clone(), bridge.clone());
        }

        let mut state = self
            .state
            .lock()
            .map_err(|_| "Harness Host is unavailable.".to_string())?;
        *state = match &result {
            Ok(bridge) => RuntimeState::Running {
                user_id: user_id.to_string(),
                bridge: bridge.clone(),
            },
            Err(_) => RuntimeState::Vacant,
        };
        self.started.notify_all();
        result
    }

    fn start_health_supervisor(&self, app: AppHandle, bridge: Arc<HarnessHostBridge>) {
        let supervisors = self.health_supervisor_generation.clone();
        let generation = supervisors.fetch_add(1, Ordering::AcqRel) + 1;
        let health = self.commit_health.clone();
        let artifact_supervisors = supervisors.clone();
        let artifact_store = self.store.clone();
        let artifacts = self.artifacts.clone();
        let artifact_recovery_gate = self.artifact_recovery_gate.clone();
        tauri::async_runtime::spawn(async move {
            let mut published = StorageHealth::Healthy;
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                if supervisors.load(Ordering::Acquire) != generation {
                    return;
                }
                let current = health.health();
                if current == published {
                    continue;
                }
                emit_storage_health(&app, current);
                if current == StorageHealth::Stalled {
                    bridge.interrupt_active_sessions().await;
                }
                published = current;
            }
        });
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                if artifact_supervisors.load(Ordering::Acquire) != generation {
                    return;
                }
                let store = artifact_store.clone();
                let artifacts = artifacts.clone();
                let recovery_gate = artifact_recovery_gate.clone();
                let result = tauri::async_runtime::spawn_blocking(move || {
                    let _guard = recovery_gate
                        .lock()
                        .map_err(|_| "local output recovery lock is unavailable".to_string())?;
                    artifacts.recover_interrupted(&store, true, chrono::Utc::now().timestamp())
                })
                .await;
                if matches!(result, Ok(Err(_)) | Err(_)) {
                    eprintln!("[harness-host] local output recovery is waiting for storage");
                }
            }
        });
    }

    fn ensure_artifact_recovery(&self) -> Result<(), String> {
        // Bounded acquisition. This gate is held across crash-recovery work, so
        // an unbounded `lock()` here would let one slow recovery pin every
        // caller past any deadline the renderer could enforce.
        let _guard = acquire_until(
            &self.artifact_recovery_gate,
            deadlines::HARNESS_RECOVERY_LOCK_BOUND,
        )
        .ok_or_else(|| "Local output recovery is unavailable.".to_string())?;
        let mut recovered = self
            .artifact_recovery_complete
            .lock()
            .map_err(|_| "Local output recovery is unavailable.".to_string())?;
        if *recovered {
            return Ok(());
        }
        self.artifacts
            .recover_interrupted(&self.store, false, chrono::Utc::now().timestamp())?;
        *recovered = true;
        Ok(())
    }

    /// Run one bridge-path command under the composed native deadline.
    ///
    /// The deadline is a backstop, not the mechanism: each phase below enforces
    /// its own bound, because dropping this future cannot cancel `spawn_blocking`
    /// work already running. What this guarantees is that the caller is always
    /// told something, which is the property whose absence produced a false
    /// "Exec needs to restart".
    pub async fn request(
        self: Arc<Self>,
        app: AppHandle,
        user_id: String,
        request: HarnessRequest,
    ) -> Result<HarnessResponse, ServiceError> {
        match tokio::time::timeout(
            deadlines::HARNESS_NATIVE_DEADLINE,
            self.request_within_phase_bounds(app, user_id, request),
        )
        .await
        {
            Ok(result) => result,
            // Phase work may still be completing; say only what is true. The
            // durable ledger, not this outcome, records what actually happened.
            Err(_) => Err(ServiceError::new(
                HARNESS_TIMEOUT_CODE,
                "Exec stopped waiting for the coding agent. Try again.",
                true,
            )),
        }
    }

    async fn request_within_phase_bounds(
        self: Arc<Self>,
        app: AppHandle,
        user_id: String,
        request: HarnessRequest,
    ) -> Result<HarnessResponse, ServiceError> {
        let bridge = tauri::async_runtime::spawn_blocking(move || self.bridge(&app, &user_id))
            .await
            .map_err(|_| {
                ServiceError::new(
                    "harness_unavailable",
                    "Coding agents are unavailable right now.",
                    true,
                )
            })?
            .map_err(|_| {
                ServiceError::new(
                    "harness_unavailable",
                    "Coding agents are unavailable right now.",
                    true,
                )
            })?;
        bridge.request(request).await.map_err(service_error)
    }

    /// Close must never boot a host merely to tell it about a session from a
    /// previous process lifetime. A missing running bridge means the remote
    /// process is already gone, so only local terminal cleanup remains.
    async fn request_if_running(
        &self,
        user_id: &str,
        request: HarnessRequest,
    ) -> Option<Result<HarnessResponse, ServiceError>> {
        let bridge = match self.state.lock() {
            Ok(state) => match &*state {
                RuntimeState::Running {
                    user_id: running_user_id,
                    bridge,
                } if running_user_id == user_id => Some(bridge.clone()),
                RuntimeState::Vacant | RuntimeState::Starting | RuntimeState::Running { .. } => {
                    None
                }
            },
            Err(_) => None,
        }?;
        Some(bridge.request(request).await.map_err(service_error))
    }

    pub fn shutdown(&self) {
        self.health_supervisor_generation
            .fetch_add(1, Ordering::AcqRel);
        let bridge = match self.state.lock() {
            Ok(mut state) => match std::mem::replace(&mut *state, RuntimeState::Vacant) {
                RuntimeState::Running { bridge, .. } => Some(bridge),
                RuntimeState::Vacant | RuntimeState::Starting => None,
            },
            Err(_) => None,
        };
        self.started.notify_all();
        if let Some(bridge) = bridge {
            bridge.shutdown();
        }
    }

    /// Restart after a persisted launch setting changes. A running vendor
    /// session cannot safely be switched to a different executable in place.
    pub fn restart(&self) {
        self.shutdown();
    }

    /// A closed conversation must not retain its sequence counter for the rest
    /// of the desktop lifetime. The host may reuse a native id after close.
    pub fn forget_session(&self, conversation_id: &str) {
        if let Ok(state) = self.state.lock() {
            if let RuntimeState::Running { bridge, .. } = &*state {
                bridge.forget_session(conversation_id);
            }
        }
    }
}

struct DesktopEventObserver {
    app: AppHandle,
    store: Arc<Store>,
    commit_health: Arc<CommitHealthMonitor>,
    artifacts: Arc<ArtifactStore>,
    artifact_recovery_complete: Arc<Mutex<bool>>,
    artifact_recovery_gate: Arc<Mutex<()>>,
    user_id: String,
    diagnostics: Arc<TranscriptDiagnosticCounters>,
}

impl EventObserver for DesktopEventObserver {
    fn observe(&self, envelope: HarnessEventEnvelope) -> Result<(), ObserveError> {
        self.diagnostics.observed();
        if let Some(conversation_id) = envelope.session_id.as_deref() {
            let commit = self.commit_health.begin();
            if let Err(error) = self.store.append_harness_event(
                conversation_id,
                &envelope,
                chrono::Utc::now().timestamp(),
            ) {
                self.diagnostics.persistence_failed();
                eprintln!(
                    "[harness-host] event persistence refused for session {conversation_id}: {error}"
                );
                let session_fault = is_session_persistence_fault(&error);
                if !session_fault {
                    return Err(ObserveError::StoreFault {
                        category: "store_unavailable",
                    });
                }
                return Err(ObserveError::SessionFault {
                    session_id: conversation_id.to_owned(),
                    exec_turn_id: envelope.exec_turn_id,
                    category: "event_persistence",
                });
            }
            commit.complete();
            self.diagnostics.committed();
        }
        if let Err(error) = self.app.emit(HARNESS_EVENT, envelope) {
            eprintln!("[harness-host] could not publish a harness event: {error}");
        }
        Ok(())
    }

    fn reject(&self, reason: String) {
        self.diagnostics.rejected();
        eprintln!("[harness-host] ignored an invalid native event: {reason}");
    }

    fn quarantine(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        category: &'static str,
    ) -> Result<(), ObserveError> {
        self.diagnostics.quarantined();
        self.store
            .quarantine_host_conversation(session_id, exec_turn_id, chrono::Utc::now().timestamp())
            .map_err(|_| ObserveError::StoreFault {
                category: "store_unavailable",
            })?;
        emit_persistence_failure(
            &self.app,
            session_id,
            exec_turn_id.map(str::to_owned),
            category,
            "session",
        );
        Ok(())
    }

    fn disconnected(&self) {
        eprintln!("[harness-host] process disconnected");
        let store = self.store.clone();
        let artifacts = self.artifacts.clone();
        let recovery_complete = self.artifact_recovery_complete.clone();
        let recovery_gate = self.artifact_recovery_gate.clone();
        if let Ok(mut complete) = recovery_complete.lock() {
            *complete = false;
        }
        let _ = std::thread::Builder::new()
            .name("artifact-crash-recovery".into())
            .spawn(move || {
                let Ok(_guard) = recovery_gate.lock() else {
                    return;
                };
                if artifacts
                    .recover_interrupted(&store, false, chrono::Utc::now().timestamp())
                    .is_err()
                {
                    eprintln!("[harness-host] local output recovery is waiting for storage");
                } else if let Ok(mut complete) = recovery_complete.lock() {
                    *complete = true;
                }
            });
    }

    fn epoch_failed(&self, active_turns: Vec<(String, String)>, category: &'static str) {
        self.diagnostics.epoch_failed();
        for (conversation_id, exec_turn_id) in active_turns {
            emit_persistence_failure(
                &self.app,
                &conversation_id,
                Some(exec_turn_id),
                category,
                "global",
            );
        }
    }

    fn content_request(
        &self,
        request: super::protocol::HarnessContentRequest,
    ) -> Result<super::protocol::HarnessContentResponse, super::protocol::HarnessFailure> {
        let result = match request {
            super::protocol::HarnessContentRequest::OpenRequest(request) => {
                self.open_content(request)
            }
            super::protocol::HarnessContentRequest::CloseRequest(request) => {
                self.close_content(request)
            }
            super::protocol::HarnessContentRequest::AbortRequest(request) => {
                self.abort_content(request)
            }
        };
        match &result {
            Ok(super::protocol::HarnessContentResponse::GrantResult(_)) => {
                self.diagnostics.artifact_opened();
            }
            Ok(super::protocol::HarnessContentResponse::FinalizedResult(finalized)) => {
                self.diagnostics
                    .artifact_finalized(finalized.byte_count.try_into().unwrap_or(0));
            }
            Err(_) => self.diagnostics.artifact_failed(),
        }
        result
    }
}

impl DesktopEventObserver {
    fn open_content(
        &self,
        request: super::protocol::ContentOpenRequest,
    ) -> Result<super::protocol::HarnessContentResponse, super::protocol::HarnessFailure> {
        validate_content_identity(
            &request.session_id,
            &request.exec_turn_id,
            &request.artifact_stream_key,
        )?;
        if request.owner_canonical_key.is_empty()
            || request.owner_canonical_key.len() > 1024
            || request.block_key.is_empty()
            || request.block_key.len() > 256
            || request.ordinal < 0
            || request.content_model_version <= 0
            || request.semantic_type.is_empty()
            || request.semantic_type.len() > 256
            || request.revision < 0
            || request
                .label
                .as_ref()
                .is_some_and(|label| label.is_empty() || label.len() > 512)
            || request.media_type.is_empty()
            || request.media_type.len() > 256
            || request
                .relation
                .as_ref()
                .is_some_and(|relation| relation.is_empty() || relation.len() > 256)
        {
            return Err(content_failure(
                "The local output description is invalid.",
                false,
            ));
        }
        let maximum_bytes = u64::try_from(request.maximum_bytes)
            .ok()
            .filter(|bytes| *bytes > 0 && *bytes <= MAX_ARTIFACT_BYTES)
            .ok_or_else(|| content_failure("The local output is too large.", false))?;
        if let Some(finalized) = self
            .store
            .finalized_artifact_ingest(&request.session_id, &request.artifact_stream_key)
            .map_err(|_| content_failure("Exec could not verify local output.", true))?
        {
            let same_stream = finalized.turn_id == request.exec_turn_id
                && finalized.owner_canonical_key == request.owner_canonical_key
                && finalized.block_key == request.block_key
                && finalized.ordinal == request.ordinal
                && finalized.content_model_version == request.content_model_version
                && finalized.semantic_type == request.semantic_type
                && finalized.label == request.label
                && finalized.revision == request.revision
                && finalized.media_type == request.media_type
                && finalized.relation == request.relation
                && finalized.maximum_bytes == request.maximum_bytes;
            if !same_stream {
                return Err(content_failure(
                    "This local output identity is already in use.",
                    false,
                ));
            }
            return Ok(content_finalized(
                request.session_id,
                request.artifact_stream_key,
                Some(finalized.artifact_id),
                finalized.byte_count,
                finalized.complete,
            ));
        }
        let now = chrono::Utc::now().timestamp();
        let expires_at = now + ARTIFACT_GRANT_TTL_SECONDS;
        let grant = self
            .artifacts
            .create_staging_grant(maximum_bytes, expires_at)
            .map_err(|_| content_failure("Exec could not prepare local output.", true))?;
        let staging_path = match grant.staging_path.to_str() {
            Some(path) => path.to_owned(),
            None => {
                let _ = self
                    .artifacts
                    .abort_staging(&grant.staging_name, maximum_bytes);
                return Err(content_failure(
                    "Exec could not prepare local output.",
                    false,
                ));
            }
        };
        let ingest = NewArtifactIngest {
            id: &grant.ingest_id,
            user_id: &self.user_id,
            conversation_id: &request.session_id,
            turn_id: &request.exec_turn_id,
            owner_canonical_key: &request.owner_canonical_key,
            artifact_stream_key: &request.artifact_stream_key,
            block_key: &request.block_key,
            ordinal: request.ordinal,
            content_model_version: request.content_model_version,
            semantic_type: &request.semantic_type,
            label: request.label.as_deref(),
            revision: request.revision,
            capability_token_hash: &grant.capability_token_hash,
            staging_name: &grant.staging_name,
            media_type: &request.media_type,
            relation: request.relation.as_deref(),
            maximum_bytes,
            expires_at,
            now,
        };
        if self.store.begin_artifact_ingest(ingest).is_err() {
            let _ = self
                .artifacts
                .abort_staging(&grant.staging_name, maximum_bytes);
            return Err(content_failure(
                "Exec could not prepare local output.",
                true,
            ));
        }
        Ok(super::protocol::HarnessContentResponse::GrantResult(
            super::protocol::ContentGrantResult {
                op: "content.grant".into(),
                session_id: request.session_id,
                artifact_stream_key: request.artifact_stream_key,
                staging_path,
                capability_token: grant.capability_token,
                maximum_bytes: request.maximum_bytes,
                expires_at,
            },
        ))
    }

    fn close_content(
        &self,
        request: super::protocol::ContentCloseRequest,
    ) -> Result<super::protocol::HarnessContentResponse, super::protocol::HarnessFailure> {
        validate_content_identity(
            &request.session_id,
            &request.exec_turn_id,
            &request.artifact_stream_key,
        )?;
        let now = chrono::Utc::now().timestamp();
        let ingest = self
            .store
            .claim_artifact_ingest(&request.session_id, &request.artifact_stream_key, now)
            .map_err(|_| content_failure("Exec could not verify local output.", true))?
            .ok_or_else(|| content_failure("This local output is no longer available.", false))?;
        if ingest.turn_id != request.exec_turn_id {
            let _ = self.store.release_artifact_ingest(&ingest.id, now);
            return Err(content_failure(
                "This local output is no longer available.",
                false,
            ));
        }
        let byte_count = match u64::try_from(request.byte_count) {
            Ok(byte_count) => byte_count,
            Err(_) => {
                let _ = self.store.release_artifact_ingest(&ingest.id, now);
                return Err(content_failure("The local output size is invalid.", false));
            }
        };
        if request.sha256.len() != 64
            || !request
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            let _ = self.store.release_artifact_ingest(&ingest.id, now);
            return Err(content_failure(
                "The local output checksum is invalid.",
                false,
            ));
        }
        let finalized = match self.artifacts.finalize_staging(FinalizeStagingRequest {
            staging_name: &ingest.staging_name,
            capability_token: &request.capability_token,
            expected_token_hash: &ingest.capability_token_hash,
            declared_bytes: byte_count,
            declared_sha256: &request.sha256,
            maximum_bytes: ingest.maximum_bytes,
            now,
            expires_at: ingest.expires_at,
        }) {
            Ok(finalized) => finalized,
            Err(_) => {
                let _ = self.store.release_artifact_ingest(&ingest.id, now);
                return Err(content_failure("Exec could not verify local output.", true));
            }
        };
        let artifact_id = self
            .store
            .finish_artifact_ingest(&ingest, &finalized.artifact, true, now)
            .map_err(|_| content_failure("Exec could not save local output.", true))?;
        Ok(content_finalized(
            request.session_id,
            request.artifact_stream_key,
            Some(artifact_id),
            request.byte_count,
            true,
        ))
    }

    fn abort_content(
        &self,
        request: super::protocol::ContentAbortRequest,
    ) -> Result<super::protocol::HarnessContentResponse, super::protocol::HarnessFailure> {
        validate_content_identity(
            &request.session_id,
            &request.exec_turn_id,
            &request.artifact_stream_key,
        )?;
        let now = chrono::Utc::now().timestamp();
        let ingest = self
            .store
            .claim_artifact_ingest(&request.session_id, &request.artifact_stream_key, now)
            .map_err(|_| content_failure("Exec could not preserve local output.", true))?
            .ok_or_else(|| content_failure("This local output is no longer available.", false))?;
        if ingest.turn_id != request.exec_turn_id {
            let _ = self.store.release_artifact_ingest(&ingest.id, now);
            return Err(content_failure(
                "This local output is no longer available.",
                false,
            ));
        }
        if !ArtifactStore::capability_matches(
            &request.capability_token,
            &ingest.capability_token_hash,
        ) {
            let _ = self.store.release_artifact_ingest(&ingest.id, now);
            return Err(content_failure(
                "This local output is no longer available.",
                false,
            ));
        }
        let finalized = match self
            .artifacts
            .abort_staging(&ingest.staging_name, ingest.maximum_bytes)
        {
            Ok(finalized) => finalized,
            Err(_) => {
                let _ = self.store.release_artifact_ingest(&ingest.id, now);
                return Err(content_failure(
                    "Exec could not preserve local output.",
                    true,
                ));
            }
        };
        let (artifact_id, byte_count) = if let Some(finalized) = finalized {
            let artifact_id = self
                .store
                .finish_artifact_ingest(&ingest, &finalized.artifact, false, now)
                .map_err(|_| content_failure("Exec could not preserve local output.", true))?;
            (Some(artifact_id), finalized.artifact.byte_count as i64)
        } else {
            self.store
                .finish_unavailable_artifact_ingest(&ingest, 0, now)
                .map_err(|_| content_failure("Exec could not preserve local output.", true))?;
            (None, 0)
        };
        Ok(content_finalized(
            request.session_id,
            request.artifact_stream_key,
            artifact_id,
            byte_count,
            false,
        ))
    }
}

fn validate_content_identity(
    session_id: &str,
    exec_turn_id: &str,
    stream_key: &str,
) -> Result<(), super::protocol::HarnessFailure> {
    if session_id.is_empty()
        || exec_turn_id.is_empty()
        || stream_key.is_empty()
        || session_id.len() > 256
        || exec_turn_id.len() > 256
        || stream_key.len() > 256
    {
        return Err(content_failure(
            "The local output identity is invalid.",
            false,
        ));
    }
    Ok(())
}

fn content_finalized(
    session_id: String,
    artifact_stream_key: String,
    artifact_id: Option<String>,
    byte_count: i64,
    complete: bool,
) -> super::protocol::HarnessContentResponse {
    super::protocol::HarnessContentResponse::FinalizedResult(
        super::protocol::ContentFinalizedResult {
            op: "content.finalized".into(),
            session_id,
            artifact_stream_key,
            artifact_id,
            byte_count,
            complete,
        },
    )
}

fn content_failure(message: &str, retryable: bool) -> super::protocol::HarnessFailure {
    super::protocol::HarnessFailure {
        code: if retryable {
            super::protocol::HarnessFailureCode::InternalError
        } else {
            super::protocol::HarnessFailureCode::InvalidRequest
        },
        message: message.into(),
        retryable,
    }
}

fn emit_storage_health(app: &AppHandle, health: StorageHealth) {
    let state = match health {
        StorageHealth::Healthy => "healthy",
        StorageHealth::Degraded => "degraded",
        StorageHealth::Stalled => "stalled",
    };
    if let Err(error) = app.emit(HARNESS_STORAGE_HEALTH, HarnessStorageHealth { state }) {
        eprintln!("[harness-host] could not publish local storage health: {error}");
    }
}

fn emit_persistence_failure(
    app: &AppHandle,
    conversation_id: &str,
    exec_turn_id: Option<String>,
    category: &'static str,
    scope: &'static str,
) {
    let notice = HarnessPersistenceFailure {
        conversation_id: conversation_id.to_owned(),
        exec_turn_id,
        category,
        scope,
    };
    if let Err(error) = app.emit(HARNESS_PERSISTENCE_FAILURE, notice) {
        eprintln!("[harness-host] could not publish a persistence failure: {error}");
    }
}

fn is_session_persistence_fault(error: &LedgerError) -> bool {
    matches!(
        error,
        LedgerError::UnknownConversation
            | LedgerError::NotOwned
            | LedgerError::TooLarge { .. }
            | LedgerError::InvalidEvent(_)
    )
}

/// Run the payload-free, read-only transcript and artifact integrity audit.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessTranscriptDiagnostics {
    integrity: crate::store::integrity::TranscriptIntegrityReport,
    runtime: TranscriptDiagnosticSnapshot,
}

#[tauri::command]
pub async fn harness_transcript_integrity(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
) -> Result<HarnessTranscriptDiagnostics, ServiceError> {
    let _user_id = authenticated_user(&auth)?;
    let store = runtime.store.clone();
    let artifacts = runtime.artifacts.clone();
    let counters = runtime.diagnostics.clone();
    let integrity = tauri::async_runtime::spawn_blocking(move || {
        store.transcript_integrity_report(&artifacts, chrono::Utc::now().timestamp())
    })
    .await
    .map_err(|_| {
        ServiceError::new(
            "transcript_integrity_unavailable",
            "Exec could not inspect local conversation integrity.",
            true,
        )
    })?
    .map_err(|_| {
        ServiceError::new(
            "transcript_integrity_unavailable",
            "Exec could not inspect local conversation integrity.",
            true,
        )
    })?;
    Ok(HarnessTranscriptDiagnostics {
        integrity,
        runtime: counters.snapshot(),
    })
}

/// Refresh the available native harnesses. This is the only operation Settings
/// needs before a person has chosen a worktree conversation.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_inventory(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    refresh_inventory(runtime.inner().clone(), app, user_id, harness_id).await
}

/// Read the selected adapter's native model catalog without creating a durable
/// Exec conversation. Rust resolves the worktree so the renderer cannot choose
/// an arbitrary process working directory.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_models(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    work: State<'_, Arc<WorkService>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    thread_id: String,
    harness_id: String,
) -> Result<ModelsListResult, ServiceError> {
    validate_harness_selection(&harness_id, None)?;
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let scope = owned_execution_scope(
        runtime.store.clone(),
        work.inner().clone(),
        user_id.clone(),
        thread_id.clone(),
    )
    .await?;
    let label_user_id = user_id.clone();
    let response = runtime
        .clone()
        .request(
            app,
            user_id,
            HarnessRequest::ModelsListRequest(ModelsListRequest {
                harness_id: HarnessId(harness_id),
                op: "models.list".into(),
                thread_id,
                worktree_path: scope.working_directory,
            }),
        )
        .await?;
    match response {
        HarnessResponse::ModelsListResult(result) => {
            remember_display_labels(
                &runtime,
                &label_user_id,
                &[(result.harness_id.0.clone(), None, result.models.clone())],
            )
            .await;
            Ok(result)
        }
        _ => Err(ServiceError::new(
            "harness_unavailable",
            "The coding agent did not return its models.",
            true,
        )),
    }
}

/// Cache the human labels a reachable coding agent just reported.
///
/// Saved conversations outlive an agent's availability. Persisting the labels
/// while the agent is reachable is what lets the Conversations list keep saying
/// `Codex - GPT-5.6` after that agent is signed out, offline, or uninstalled,
/// instead of exposing an internal identifier.
///
/// Labels are scoped to the account that observed them, because an adapter may
/// report account-specific model aliases or deployment names.
///
/// This is best effort by design: a label cache miss must never fail the
/// inventory or model request a person is actually waiting on.
async fn remember_display_labels(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    entries: &[(String, Option<String>, Vec<HarnessModel>)],
) {
    let mut owned: Vec<(String, Option<String>, String)> = Vec::new();
    for (harness_id, display_name, models) in entries {
        if let Some(display_name) = display_name {
            owned.push((harness_id.clone(), None, display_name.clone()));
        }
        for model in models {
            owned.push((
                harness_id.clone(),
                Some(model.id.clone()),
                model.display_name.clone(),
            ));
        }
    }
    if owned.is_empty() {
        return;
    }
    let store = runtime.store.clone();
    let user_id = user_id.to_string();
    let now = chrono::Utc::now().timestamp();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let labels: Vec<HarnessDisplayLabel<'_>> = owned
            .iter()
            .map(|(harness_id, model_id, display_name)| HarnessDisplayLabel {
                harness_id,
                model_id: model_id.as_deref(),
                display_name,
            })
            .collect();
        store.record_harness_display_labels(&user_id, &labels, now)
    })
    .await;
}

async fn refresh_inventory(
    runtime: Arc<HarnessHostRuntime>,
    app: AppHandle,
    user_id: String,
    harness_id: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    let response = runtime
        .clone()
        .request(
            app.clone(),
            user_id.clone(),
            HarnessRequest::InventoryRefreshRequest(InventoryRefreshRequest {
                harness_id: harness_id.map(HarnessId),
                op: "inventory.refresh".into(),
            }),
        )
        .await?;
    match response {
        HarnessResponse::InventoryResult(mut result) => {
            let store = runtime.store.clone();
            let label_user_id = user_id.clone();
            let enabled = tauri::async_runtime::spawn_blocking(move || {
                store.enabled_harness_ids(&user_id).map_err(|_| {
                    ServiceError::new(
                        "workspace_unavailable",
                        "The local workspace is unavailable.",
                        true,
                    )
                })
            })
            .await
            .map_err(|_| ServiceError::internal())??;
            for item in &mut result.items {
                item.enabled = Some(enabled.contains(&item.harness_id.0));
            }
            let labels: Vec<(String, Option<String>, Vec<HarnessModel>)> = result
                .items
                .iter()
                .map(|item| {
                    (
                        item.harness_id.0.clone(),
                        Some(item.display_name.clone()),
                        item.models.clone(),
                    )
                })
                .collect();
            remember_display_labels(&runtime, &label_user_id, &labels).await;
            Ok(result)
        }
        _ => Err(ServiceError::new(
            "harness_unavailable",
            "Coding agents did not return their availability.",
            true,
        )),
    }
}

/// Persist whether one installed and ready coding agent may appear in the
/// composer. Detection remains authoritative, so an unavailable agent cannot be
/// enabled by submitting a renderer boolean.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_set_enabled(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: String,
    enabled: bool,
) -> Result<InventoryResult, ServiceError> {
    validate_configuration_ids(&harness_id, "enablement")?;
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let inventory = refresh_inventory(
        runtime.clone(),
        app.clone(),
        user_id.clone(),
        Some(harness_id.clone()),
    )
    .await?;
    if enabled {
        let ready = inventory.items.iter().any(|item| {
            item.harness_id.0 == harness_id
                && item.detected
                && item.readiness == super::protocol::HarnessReadiness::Ready
        });
        if !ready {
            return Err(ServiceError::new(
                "harness_unavailable",
                "Finish setting up this coding agent before enabling it.",
                true,
            ));
        }
    }
    let store = runtime.store.clone();
    let store_user_id = user_id.clone();
    let store_harness_id = harness_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        store
            .set_harness_enabled(
                &store_user_id,
                &store_harness_id,
                enabled,
                chrono::Utc::now().timestamp(),
            )
            .map_err(|_| {
                ServiceError::new(
                    "workspace_unavailable",
                    "The local workspace is unavailable.",
                    true,
                )
            })
    })
    .await
    .map_err(|_| ServiceError::internal())??;
    refresh_inventory(runtime, app, user_id, Some(harness_id)).await
}

/// Persist one audited executable override and restart the managed host.
///
/// The renderer can submit a string but cannot declare what it controls: Rust
/// first probes the selected pack and accepts a path only for its declared
/// `executable_path` target. Restarting prevents a process from silently mixing
/// adapters launched with different executables.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_set_executable_path(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: String,
    target_id: String,
    executable_path: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let target = probe_configuration(
        runtime.clone(),
        app.clone(),
        user_id.clone(),
        harness_id.clone(),
        target_id,
    )
    .await?;
    if target.kind != HarnessConfigurationTargetKind::ExecutablePath {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot change its executable.",
            false,
        ));
    }

    let validated_path = executable_path
        .as_deref()
        .map(validate_executable_path)
        .transpose()?;
    let store = runtime.store.clone();
    let store_user_id = user_id.clone();
    let store_harness_id = harness_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        store
            .set_harness_executable_path(
                &store_user_id,
                &store_harness_id,
                validated_path.as_deref(),
                chrono::Utc::now().timestamp(),
            )
            .map_err(|_| {
                ServiceError::new(
                    "workspace_unavailable",
                    "The local workspace is unavailable.",
                    true,
                )
            })
    })
    .await
    .map_err(|_| ServiceError::internal())??;

    let restart_runtime = runtime.clone();
    tauri::async_runtime::spawn_blocking(move || restart_runtime.restart())
        .await
        .map_err(|_| ServiceError::internal())?;
    refresh_inventory(runtime, app, user_id, Some(harness_id)).await
}

/// Open only an adapter-declared configuration file or its parent folder.
///
/// A renderer path is never accepted. The adapter provides the location on the
/// typed seam, and it must remain inside the current user's home directory.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_open_configuration(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: String,
    target_id: String,
) -> Result<(), ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let user_id = authenticated_user(&auth)?;
    let target =
        probe_configuration(runtime.inner().clone(), app, user_id, harness_id, target_id).await?;
    if target.kind != HarnessConfigurationTargetKind::File {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot be opened.",
            false,
        ));
    }
    let location = target.location.ok_or_else(|| {
        ServiceError::new(
            "harness_setting_unavailable",
            "This coding agent did not provide a configuration location.",
            true,
        )
    })?;
    open_harness_configuration_path(PathBuf::from(location)).await
}

/// Store or clear an adapter-declared API key in the operating system keychain.
///
/// No key is ever written to SQLite, emitted through IPC, included in an error,
/// or retained in React state after this command resolves. A host restart makes
/// the new key visible only to the matching Claude Code child process.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_set_api_key(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: String,
    target_id: String,
    api_key: Option<String>,
) -> Result<InventoryResult, ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let target = probe_configuration(
        runtime.clone(),
        app.clone(),
        user_id.clone(),
        harness_id.clone(),
        target_id,
    )
    .await?;
    if target.kind != HarnessConfigurationTargetKind::ApiKey || harness_id != "claude_code" {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot store an API key.",
            false,
        ));
    }
    let api_key = api_key.filter(|key| !key.is_empty());
    if api_key.as_deref().is_some_and(|key| key.len() > 16 * 1024) {
        return Err(ServiceError::new(
            "invalid_api_key",
            "This API key is too large.",
            false,
        ));
    }
    let keychain_user_id = user_id.clone();
    let keychain_harness_id = harness_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        set_harness_api_key(&keychain_user_id, &keychain_harness_id, api_key.as_deref())
    })
    .await
    .map_err(|_| ServiceError::internal())??;

    let restart_runtime = runtime.clone();
    tauri::async_runtime::spawn_blocking(move || restart_runtime.restart())
        .await
        .map_err(|_| ServiceError::internal())?;
    refresh_inventory(runtime, app, user_id, Some(harness_id)).await
}

/// Begin the vendor's own sign-in flow for a declared `sign_in` target.
///
/// The renderer supplies only a target identity. Rust maps that identity to a
/// fixed vendor command and owns its process group. There is no generic command
/// field and no terminal transcript to emulate as product UI.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_start_sign_in(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    harness_id: String,
    target_id: String,
) -> Result<(), ServiceError> {
    validate_configuration_ids(&harness_id, &target_id)?;
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let target = probe_configuration(
        runtime.clone(),
        app,
        user_id.clone(),
        harness_id.clone(),
        target_id,
    )
    .await?;
    if target.kind != HarnessConfigurationTargetKind::SignIn {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "That coding agent setting cannot start sign-in.",
            false,
        ));
    }
    let executable = {
        let store = runtime.store.clone();
        let paths =
            tauri::async_runtime::spawn_blocking(move || store.harness_executable_paths(&user_id))
                .await
                .map_err(|_| ServiceError::internal())?
                .map_err(|_| {
                    ServiceError::new(
                        "workspace_unavailable",
                        "The local workspace is unavailable.",
                        true,
                    )
                })?;
        paths
            .get(&harness_id)
            .cloned()
            .unwrap_or_else(|| harness_id.clone())
    };
    let args: Vec<OsString> = match harness_id.as_str() {
        // Device auth is Codex's own browser flow. No provider credential is
        // sent through Exec or persisted by Exec.
        "codex" => vec!["login".into(), "--device-auth".into()],
        _ => {
            return Err(ServiceError::new(
                "harness_setting_unavailable",
                "This coding agent does not support sign-in from Exec yet.",
                false,
            ))
        }
    };
    tauri::async_runtime::spawn(async move {
        let _ = crate::operation::process::run(
            crate::operation::process::ProcessSpec::new(
                executable,
                crate::operation::policy::HARNESS_AUTH,
            )
            .args(args)
            .output_limit_bytes(64 * 1024),
            None,
        )
        .await;
    });
    Ok(())
}

async fn probe_configuration(
    runtime: Arc<HarnessHostRuntime>,
    app: AppHandle,
    user_id: String,
    harness_id: String,
    target_id: String,
) -> Result<super::protocol::HarnessConfigurationTarget, ServiceError> {
    let response = runtime
        .request(
            app,
            user_id,
            HarnessRequest::ConfigurationProbeRequest(ConfigurationProbeRequest {
                harness_id: HarnessId(harness_id),
                op: "configuration.probe".into(),
                target_id,
            }),
        )
        .await?;
    match response {
        HarnessResponse::ConfigurationProbeResult(ConfigurationProbeResult { target, .. }) => {
            Ok(target)
        }
        _ => Err(unexpected_response()),
    }
}

fn validate_configuration_ids(harness_id: &str, target_id: &str) -> Result<(), ServiceError> {
    if harness_id.is_empty()
        || harness_id.len() > 128
        || target_id.is_empty()
        || target_id.len() > 128
    {
        return Err(ServiceError::new(
            "invalid_harness_setting",
            "Choose a coding agent setting offered by this agent.",
            false,
        ));
    }
    Ok(())
}

fn validate_executable_path(path: &str) -> Result<String, ServiceError> {
    if path.is_empty() || path.len() > 4_096 {
        return Err(ServiceError::new(
            "invalid_executable_path",
            "Choose a valid coding agent executable.",
            false,
        ));
    }
    let candidate = Path::new(path);
    if !candidate.is_absolute() {
        return Err(ServiceError::new(
            "invalid_executable_path",
            "Choose an absolute path to the coding agent executable.",
            false,
        ));
    }
    let canonical = candidate.canonicalize().map_err(|_| {
        ServiceError::new(
            "invalid_executable_path",
            "The selected coding agent executable could not be found.",
            false,
        )
    })?;
    if !canonical.is_file() || !is_executable(&canonical) {
        return Err(ServiceError::new(
            "invalid_executable_path",
            "The selected file is not an executable coding agent.",
            false,
        ));
    }
    canonical.into_os_string().into_string().map_err(|_| {
        ServiceError::new(
            "invalid_executable_path",
            "The selected executable path is not supported.",
            false,
        )
    })
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|metadata| metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

async fn open_harness_configuration_path(path: PathBuf) -> Result<(), ServiceError> {
    let home = std::env::var_os("HOME").map(PathBuf::from).ok_or_else(|| {
        ServiceError::new(
            "harness_setting_unavailable",
            "Your home folder is unavailable.",
            true,
        )
    })?;
    if !path.is_absolute() || !path.starts_with(&home) {
        return Err(ServiceError::new(
            "harness_setting_unavailable",
            "This coding agent configuration is unavailable.",
            true,
        ));
    }
    let destination = if path.exists() {
        path
    } else {
        path.parent().map(Path::to_path_buf).ok_or_else(|| {
            ServiceError::new(
                "harness_setting_unavailable",
                "This coding agent configuration is unavailable.",
                true,
            )
        })?
    };
    #[cfg(target_os = "windows")]
    {
        return crate::windows_shell::open_path(destination.as_os_str()).map_err(|_| {
            ServiceError::new(
                "harness_setting_unavailable",
                "The coding agent configuration could not be opened.",
                true,
            )
        });
    }
    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        let (program, args): (&str, Vec<OsString>) = ("open", vec![destination.into_os_string()]);
        #[cfg(not(target_os = "macos"))]
        let (program, args): (&str, Vec<OsString>) =
            ("xdg-open", vec![destination.into_os_string()]);
        crate::operation::process::run(
            crate::operation::process::ProcessSpec::new(
                program,
                crate::operation::policy::FINITE_GIT,
            )
            .args(args)
            .output_limit_bytes(64 * 1024),
            None,
        )
        .await
        .map(|_| ())
        .map_err(|_| {
            ServiceError::new(
                "harness_setting_unavailable",
                "The coding agent configuration could not be opened.",
                true,
            )
        })
    }
}

fn harness_api_key(user_id: &str, harness_id: &str) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(
        "com.exec.app",
        &harness_keychain_account(user_id, harness_id),
    )
    .map_err(|_| "credential store unavailable".to_string())?;
    match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("credential store unavailable".into()),
    }
}

fn set_harness_api_key(
    user_id: &str,
    harness_id: &str,
    api_key: Option<&str>,
) -> Result<(), ServiceError> {
    let entry = keyring::Entry::new(
        "com.exec.app",
        &harness_keychain_account(user_id, harness_id),
    )
    .map_err(|_| keychain_unavailable())?;
    match api_key {
        Some(api_key) => entry
            .set_password(api_key)
            .map_err(|_| keychain_unavailable()),
        None => match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(keychain_unavailable()),
        },
    }
}

fn harness_keychain_account(user_id: &str, harness_id: &str) -> String {
    format!("harness-api-key:{user_id}:{harness_id}")
}

fn keychain_unavailable() -> ServiceError {
    ServiceError::new(
        "keychain_unavailable",
        "The system keychain is unavailable. Try again after unlocking it.",
        true,
    )
}

/// Create a durable conversation first, then create its native counterpart.
/// The renderer provides only stable ids and a selected model; Rust resolves
/// the active worktree and user ownership from SQLite.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_create(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    work: State<'_, Arc<WorkService>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
) -> Result<SessionReadyResult, ServiceError> {
    validate_harness_selection(&harness_id, model_id.as_deref())?;
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let scope = owned_execution_scope(
        runtime.store.clone(),
        work.inner().clone(),
        user_id.clone(),
        thread_id.clone(),
    )
    .await?;
    let conversation_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().timestamp();

    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_thread_id = thread_id.clone();
    let binding_harness_id = harness_id.clone();
    let expected_harness_id = harness_id.clone();
    let binding_model_id = model_id.clone();
    let binding_conversation_id = conversation_id.clone();
    run_ledger(move || {
        binding_store.create_conversation_binding(NewConversationBinding {
            id: &binding_conversation_id,
            thread_id: &binding_thread_id,
            user_id: &binding_user_id,
            title: "New conversation",
            title_source: "generated",
            harness_id: &binding_harness_id,
            selected_model_id: binding_model_id.as_deref(),
            adapter_version: None,
            transcript_protocol: "v2",
            now,
        })
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionCreateRequest(SessionCreateRequest {
                harness_id: HarnessId(harness_id),
                model_id,
                op: "session.create".into(),
                session_id: conversation_id.clone(),
                thread_id,
                worktree_path: scope.working_directory,
                transcript_protocol: Some(SessionCreateRequestTranscriptProtocol::V2),
            }),
        )
        .await;
    let ready = match response {
        Ok(HarnessResponse::SessionReadyResult(ready)) => ready,
        Ok(_) => {
            mark_conversation_failed(runtime.store.clone(), user_id, conversation_id).await;
            return Err(unexpected_response());
        }
        Err(error) => {
            // The host may still finish creating this native session after we
            // stopped waiting, so reclaim it rather than leave a vendor process
            // bound to a conversation the ledger has just marked failed.
            reclaim_unacknowledged_session(&runtime, &user_id, &conversation_id, &error).await;
            mark_conversation_failed(runtime.store.clone(), user_id, conversation_id).await;
            return Err(error);
        }
    };
    ensure_ready_binding(&ready, &conversation_id, &expected_harness_id)?;

    let bind_store = runtime.store.clone();
    let bind_user_id = user_id;
    let bind_conversation_id = conversation_id;
    let native_session_id = ready.binding.native_session_id.clone();
    let selected_model_id = ready.binding.model_id.clone();
    let adapter_version = ready.binding.adapter_version.clone();
    let binding_generation = ready.binding.binding_generation;
    let terminal_assistant_contract = ready.capabilities.terminal_assistant_contract.to_string();
    let native_reconciliation = ready.capabilities.native_reconciliation.to_string();
    run_ledger(move || {
        bind_store.bind_native_session(BindNativeSession {
            user_id: &bind_user_id,
            conversation_id: &bind_conversation_id,
            native_session_id: native_session_id.as_deref(),
            selected_model_id: selected_model_id.as_deref(),
            adapter_version: Some(&adapter_version),
            binding_generation,
            terminal_assistant_contract: &terminal_assistant_contract,
            native_reconciliation: &native_reconciliation,
            now: chrono::Utc::now().timestamp(),
        })
    })
    .await?;
    Ok(ready)
}

/// Resume a conversation using only its durable binding. The renderer cannot
/// choose a different worktree, harness, or native session id.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_resume(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    work: State<'_, Arc<WorkService>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
) -> Result<SessionReadyResult, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_conversation_id = conversation_id.clone();
    let binding = run_ledger(move || {
        binding_store
            .conversation_binding(&binding_user_id, &binding_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;
    let native_session_id = match binding.native_session_id.clone() {
        Some(native_session_id) => native_session_id,
        None => {
            mark_conversation_failed(
                runtime.store.clone(),
                user_id.clone(),
                conversation_id.clone(),
            )
            .await;
            return Err(ServiceError::new(
                "harness_session_unavailable",
                "This coding conversation cannot be resumed.",
                false,
            ));
        }
    };
    let scope = owned_execution_scope(
        runtime.store.clone(),
        work.inner().clone(),
        user_id.clone(),
        binding.thread_id.clone(),
    )
    .await?;

    let response = runtime
        .clone()
        .request(
            app.clone(),
            user_id.clone(),
            HarnessRequest::SessionResumeRequest(SessionResumeRequest {
                harness_id: HarnessId(binding.harness_id.clone()),
                model_id: binding.selected_model_id.clone(),
                native_session_id,
                op: "session.resume".into(),
                session_id: conversation_id.clone(),
                thread_id: binding.thread_id,
                worktree_path: scope.working_directory,
                transcript_protocol: Some(match binding.transcript_protocol.as_str() {
                    "v1" => SessionResumeRequestTranscriptProtocol::V1,
                    "v2" => SessionResumeRequestTranscriptProtocol::V2,
                    _ => {
                        return Err(ServiceError::new(
                            "harness_session_unavailable",
                            "This coding conversation cannot be resumed.",
                            false,
                        ));
                    }
                }),
            }),
        )
        .await;
    let ready = match response {
        Ok(HarnessResponse::SessionReadyResult(ready)) => ready,
        Ok(_) => {
            mark_conversation_failed(
                runtime.store.clone(),
                user_id.clone(),
                conversation_id.clone(),
            )
            .await;
            return Err(unexpected_response());
        }
        Err(error) => {
            // Same ambiguity as create: a late resume would rebind a native
            // session to a conversation the desktop has already failed.
            reclaim_unacknowledged_session(&runtime, &user_id, &conversation_id, &error).await;
            mark_conversation_failed(
                runtime.store.clone(),
                user_id.clone(),
                conversation_id.clone(),
            )
            .await;
            return Err(error);
        }
    };
    if let Err(error) = ensure_ready_binding(&ready, &conversation_id, &binding.harness_id) {
        mark_conversation_failed(
            runtime.store.clone(),
            user_id.clone(),
            conversation_id.clone(),
        )
        .await;
        return Err(error);
    }

    let bind_store = runtime.store.clone();
    let bind_user_id = user_id.clone();
    let bind_conversation_id = conversation_id.clone();
    let adapter_version = ready.binding.adapter_version.clone();
    let selected_model_id = ready.binding.model_id.clone();
    let native_session_id = ready.binding.native_session_id.clone();
    let binding_generation = ready.binding.binding_generation;
    let terminal_assistant_contract = ready.capabilities.terminal_assistant_contract.to_string();
    let native_reconciliation = ready.capabilities.native_reconciliation.to_string();
    run_ledger(move || {
        bind_store.bind_native_session(BindNativeSession {
            user_id: &bind_user_id,
            conversation_id: &bind_conversation_id,
            native_session_id: native_session_id.as_deref(),
            selected_model_id: selected_model_id.as_deref(),
            adapter_version: Some(&adapter_version),
            binding_generation,
            terminal_assistant_contract: &terminal_assistant_contract,
            native_reconciliation: &native_reconciliation,
            now: chrono::Utc::now().timestamp(),
        })
    })
    .await?;
    schedule_native_reconciliation(app, runtime.clone(), user_id, conversation_id);
    Ok(ready)
}

fn schedule_native_reconciliation(
    app: AppHandle,
    runtime: Arc<HarnessHostRuntime>,
    user_id: String,
    conversation_id: String,
) {
    tauri::async_runtime::spawn(async move {
        let candidate_store = runtime.store.clone();
        let candidate_user_id = user_id.clone();
        let candidate_conversation_id = conversation_id.clone();
        let turns = run_ledger(move || {
            candidate_store
                .turns_needing_native_reconciliation(&candidate_user_id, &candidate_conversation_id)
        })
        .await;
        let Ok(turns) = turns else {
            return;
        };
        for turn_id in turns {
            let begin_store = runtime.store.clone();
            let begin_user_id = user_id.clone();
            let begin_conversation_id = conversation_id.clone();
            let begin_turn_id = turn_id.clone();
            if run_ledger(move || {
                begin_store.begin_native_reconciliation(
                    &begin_user_id,
                    &begin_conversation_id,
                    &begin_turn_id,
                )
            })
            .await
            .is_err()
            {
                continue;
            }
            let succeeded = runtime
                .clone()
                .request(
                    app.clone(),
                    user_id.clone(),
                    HarnessRequest::SessionReconcileRequest(SessionReconcileRequest {
                        exec_turn_id: turn_id.clone(),
                        op: "session.reconcile".into(),
                        reason: SessionReconcileRequestReason::HostRestart,
                        session_id: conversation_id.clone(),
                    }),
                )
                .await
                .is_ok();
            let finish_store = runtime.store.clone();
            let finish_turn_id = turn_id.clone();
            if run_ledger(move || {
                finish_store.finish_native_reconciliation(&finish_turn_id, succeeded)
            })
            .await
            .is_err()
            {
                return;
            }
            if !succeeded {
                emit_persistence_failure(
                    &app,
                    &conversation_id,
                    Some(turn_id),
                    "native_reconciliation",
                    "session",
                );
            }
        }
    });
}

/// Append the exact human task before asking the native harness to act. A
/// failure is visible in the durable turn record and never silently loses work.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_send(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
    text: String,
) -> Result<AcknowledgedResult, ServiceError> {
    if text.trim().is_empty() {
        return Err(ServiceError::new(
            "empty_task",
            "Enter a task before sending it.",
            false,
        ));
    }
    if text.len() > crate::store::ledger::MAX_TEXT_BYTES {
        return Err(ServiceError::new(
            "task_too_large",
            "This task is too large to send as one message.",
            false,
        ));
    }

    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    require_writable_transcript(&runtime)?;
    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_conversation_id = conversation_id.clone();
    let binding = run_ledger(move || {
        binding_store
            .conversation_binding(&binding_user_id, &binding_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;

    let item_id = Uuid::new_v4().to_string();
    let turn_id = Uuid::new_v4().to_string();
    let append_store = runtime.store.clone();
    let append_user_id = user_id.clone();
    let append_conversation_id = conversation_id.clone();
    let append_text = text.clone();
    let append_harness_id = binding.harness_id.clone();
    let append_model_id = binding.selected_model_id.clone();
    let append_adapter_version = binding.adapter_version.clone();
    let append_turn_id = turn_id.clone();
    run_ledger(move || {
        let now = chrono::Utc::now().timestamp();
        append_store.begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id: &item_id,
                conversation_id: &append_conversation_id,
                user_id: &append_user_id,
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some(&append_text),
                payload_json: None,
                now,
            },
            turn: NewTurn {
                id: &append_turn_id,
                conversation_id: &append_conversation_id,
                user_item_id: &item_id,
                native_turn_id: None,
                harness_id: &append_harness_id,
                model_id: append_model_id.as_deref(),
                adapter_version: append_adapter_version.as_deref(),
                now,
            },
        })?;
        Ok(())
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionSendRequest(SessionSendRequest {
                exec_turn_id: turn_id.clone(),
                op: "session.send".into(),
                session_id: conversation_id,
                text,
            }),
        )
        .await;
    match response {
        Ok(HarnessResponse::AcknowledgedResult(result)) => Ok(result),
        Ok(_) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(unexpected_response())
        }
        Err(error) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(error)
        }
    }
}

/// Cooperatively stop the active native turn for one owned conversation.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_interrupt(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let owned_conversation_id = conversation_id.clone();
    run_ledger(move || {
        store
            .conversation_binding(&binding_user_id, &owned_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
            .map(|_| ())
    })
    .await?;

    match runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionInterruptRequest(SessionInterruptRequest {
                op: "session.interrupt".into(),
                session_id: conversation_id,
            }),
        )
        .await?
    {
        HarnessResponse::AcknowledgedResult(result) => Ok(result),
        _ => Err(unexpected_response()),
    }
}

/// Close one owned native session and retire its local sequence state.
///
/// Closing is an explicit lifecycle action even when the remote process has
/// already disappeared, so the durable binding cannot remain writable or leak
/// its sequence guard entry after an intentional close.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_close(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
) -> Result<AcknowledgedResult, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let owned_conversation_id = conversation_id.clone();
    run_ledger(move || {
        store
            .conversation_binding(&binding_user_id, &owned_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
            .map(|_| ())
    })
    .await?;

    let response = runtime
        .request_if_running(
            &user_id,
            HarnessRequest::SessionCloseRequest(SessionCloseRequest {
                op: "session.close".into(),
                session_id: conversation_id.clone(),
            }),
        )
        .await;

    runtime.forget_session(&conversation_id);
    let store = runtime.store.clone();
    let closed_conversation_id = conversation_id;
    let acknowledgement_session_id = closed_conversation_id.clone();
    run_ledger(move || {
        store.set_conversation_state(
            &user_id,
            &closed_conversation_id,
            ConversationState::Closed,
            chrono::Utc::now().timestamp(),
        )
    })
    .await?;

    match response {
        Some(Ok(HarnessResponse::AcknowledgedResult(result))) => Ok(result),
        Some(Ok(_)) => Err(unexpected_response()),
        Some(Err(error)) => Err(error),
        None => Ok(AcknowledgedResult {
            op: "acknowledged".into(),
            session_id: Some(acknowledgement_session_id),
        }),
    }
}

/// Invoke a harness-declared slash command. Rust records the exact native token
/// the person chose, while the Harness Host remains the authority that decides
/// whether that command is executable for this session.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_invoke_command(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
    command_id: String,
    command_slash: String,
    argument_text: Option<String>,
) -> Result<AcknowledgedResult, ServiceError> {
    if command_id.is_empty() || command_id.len() > 256 {
        return Err(ServiceError::new(
            "invalid_command",
            "Choose a command offered by the coding agent.",
            false,
        ));
    }
    if argument_text
        .as_deref()
        .is_some_and(|text| text.len() > crate::store::ledger::MAX_TEXT_BYTES)
    {
        return Err(ServiceError::new(
            "command_too_large",
            "This command input is too large.",
            false,
        ));
    }
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    require_writable_transcript(&runtime)?;
    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_conversation_id = conversation_id.clone();
    let binding = run_ledger(move || {
        binding_store
            .conversation_binding(&binding_user_id, &binding_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
    })
    .await?;

    let command_text = native_command_text(&command_slash, argument_text.as_deref())?;
    let item_id = Uuid::new_v4().to_string();
    let turn_id = Uuid::new_v4().to_string();
    let append_store = runtime.store.clone();
    let append_user_id = user_id.clone();
    let append_conversation_id = conversation_id.clone();
    let append_harness_id = binding.harness_id.clone();
    let append_model_id = binding.selected_model_id.clone();
    let append_adapter_version = binding.adapter_version.clone();
    let append_turn_id = turn_id.clone();
    run_ledger(move || {
        let now = chrono::Utc::now().timestamp();
        append_store.begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id: &item_id,
                conversation_id: &append_conversation_id,
                user_id: &append_user_id,
                source: ItemSource::User,
                kind: ItemKind::Command,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some(&command_text),
                payload_json: None,
                now,
            },
            turn: NewTurn {
                id: &append_turn_id,
                conversation_id: &append_conversation_id,
                user_item_id: &item_id,
                native_turn_id: None,
                harness_id: &append_harness_id,
                model_id: append_model_id.as_deref(),
                adapter_version: append_adapter_version.as_deref(),
                now,
            },
        })?;
        Ok(())
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionInvokeCommandRequest(SessionInvokeCommandRequest {
                argument_text,
                command_id,
                command_slash,
                exec_turn_id: turn_id.clone(),
                op: "session.invoke_command".into(),
                session_id: binding.id,
            }),
        )
        .await;
    match response {
        Ok(HarnessResponse::AcknowledgedResult(result)) => Ok(result),
        Ok(_) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(unexpected_response())
        }
        Err(error) => {
            complete_failed_turn(runtime.store.clone(), turn_id).await;
            Err(error)
        }
    }
}

fn require_writable_transcript(runtime: &HarnessHostRuntime) -> Result<(), ServiceError> {
    if runtime.commit_health.health() == StorageHealth::Stalled {
        return Err(ServiceError::new(
            "local_storage_slow",
            "Saving is taking longer than usual. Wait for Exec to finish saving, then try again.",
            true,
        ));
    }
    Ok(())
}

/// Produces the transcript text from the native command token the composer
/// selected. The internal adapter ID authorizes execution but must never leak
/// into a person's conversation history.
fn native_command_text(
    command_slash: &str,
    argument_text: Option<&str>,
) -> Result<String, ServiceError> {
    if command_slash.len() < 2
        || command_slash.len() > 256
        || !command_slash.starts_with('/')
        || command_slash.chars().any(char::is_whitespace)
    {
        return Err(ServiceError::new(
            "invalid_command",
            "Choose a command offered by the coding agent.",
            false,
        ));
    }

    Ok(argument_text.filter(|text| !text.is_empty()).map_or_else(
        || command_slash.to_owned(),
        |text| format!("{command_slash} {text}"),
    ))
}

/// Answer a pending native approval or question.
///
/// The renderer can only address a request in a conversation it owns.
/// Rust preserves the adapter-specific response object exactly, forwards it on
/// the bridge priority lane, then records the human decision in the ledger.
/// The deterministic native-event id makes a retry after an ambiguous IPC
/// result durable only once.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_session_respond(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
    native_request_id: String,
    response: Value,
) -> Result<AcknowledgedResult, ServiceError> {
    if native_request_id.trim().is_empty() || native_request_id.len() > 256 {
        return Err(ServiceError::new(
            "invalid_decision",
            "Choose one of the options requested by the coding agent.",
            false,
        ));
    }
    let response_object = response.as_object().cloned().ok_or_else(|| {
        ServiceError::new(
            "invalid_decision",
            "This response could not be sent to the coding agent.",
            false,
        )
    })?;
    let payload_json = serde_json::to_string(&serde_json::json!({
        "nativeRequestId": native_request_id,
        "response": response,
    }))
    .map_err(|_| {
        ServiceError::new(
            "invalid_decision",
            "This response could not be recorded.",
            false,
        )
    })?;
    if payload_json.len() > crate::store::ledger::MAX_PAYLOAD_BYTES {
        return Err(ServiceError::new(
            "decision_too_large",
            "This response is too large to send.",
            false,
        ));
    }

    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let binding_store = runtime.store.clone();
    let binding_user_id = user_id.clone();
    let binding_conversation_id = conversation_id.clone();
    run_ledger(move || {
        binding_store
            .conversation_binding(&binding_user_id, &binding_conversation_id)?
            .ok_or(LedgerError::UnknownConversation)
            .map(|_| ())
    })
    .await?;

    let response = runtime
        .clone()
        .request(
            app,
            user_id.clone(),
            HarnessRequest::SessionRespondRequest(SessionRespondRequest {
                native_request_id: native_request_id.clone(),
                op: "session.respond".into(),
                response: StringUnknownRecord(response_object),
                session_id: conversation_id.clone(),
            }),
        )
        .await;
    let acknowledged = match response {
        Ok(HarnessResponse::AcknowledgedResult(result)) => result,
        Ok(_) => return Err(unexpected_response()),
        Err(error) => return Err(error),
    };

    let response_item_id = Uuid::new_v4().to_string();
    let native_event_id = format!("response:{native_request_id}");
    let response_text = decision_text(&payload_json);
    let append_store = runtime.store.clone();
    let append_conversation_id = conversation_id;
    run_ledger(move || {
        append_store
            .append_item(AppendItem {
                id: &response_item_id,
                conversation_id: &append_conversation_id,
                user_id: &user_id,
                source: ItemSource::User,
                kind: ItemKind::ApprovalResponse,
                native_event_id: Some(&native_event_id),
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: response_text.as_deref(),
                payload_json: Some(&payload_json),
                now: chrono::Utc::now().timestamp(),
            })
            .map(|_| ())
    })
    .await?;

    Ok(acknowledged)
}

/// Preserve a person's free-form answer as searchable text when the selected
/// native harness accepts one. Approval selections remain in bounded metadata,
/// because their option ids are adapter protocol rather than conversation text.
fn decision_text(payload_json: &str) -> Option<String> {
    serde_json::from_str::<Value>(payload_json)
        .ok()?
        .get("response")?
        .get("answer")?
        .as_str()
        .filter(|answer| !answer.is_empty())
        .map(ToOwned::to_owned)
}

/// Read a harness-bound conversation from the append-only ledger.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_conversation_snapshot(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
    after_sequence: Option<i64>,
    before_sequence: Option<i64>,
    limit: Option<i64>,
) -> Result<HarnessConversationSnapshot, ServiceError> {
    if after_sequence.is_some() && before_sequence.is_some() {
        return Err(ServiceError::new(
            "invalid_page",
            "This conversation page could not be loaded.",
            false,
        ));
    }
    let limit = limit.unwrap_or(1_000).clamp(1, 1_000);
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        runtime
            .ensure_artifact_recovery()
            .map_err(|_| local_output_read_error())?;
        let binding = runtime
            .store
            .conversation_binding(&user_id, &conversation_id)
            .map_err(ledger_error)?
            .ok_or(LedgerError::UnknownConversation)
            .map_err(ledger_error)?;
        let items = if before_sequence.is_some() {
            runtime.store.conversation_timeline_before(
                &user_id,
                &conversation_id,
                before_sequence,
                limit,
            )
        } else {
            runtime.store.conversation_timeline(
                &user_id,
                &conversation_id,
                after_sequence.unwrap_or(0).max(0),
                limit,
            )
        }
        .map_err(ledger_error)?;
        let turns = runtime
            .store
            .conversation_turns_for_window(&user_id, &conversation_id, &items)
            .map_err(ledger_error)?;
        Ok::<_, ServiceError>(HarnessConversationSnapshot {
            binding,
            items,
            turns,
        })
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Read one bounded range from an artifact that is still referenced by an
/// authenticated user's live transcript. The renderer never receives a path.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_artifact_read_range(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    artifact_id: String,
    offset: u64,
    length: u64,
) -> Result<HarnessArtifactRange, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        runtime
            .ensure_artifact_recovery()
            .map_err(|_| local_output_read_error())?;
        let identity = runtime
            .store
            .artifact_for_range_read(&user_id, &artifact_id)
            .map_err(|_| local_output_read_error())?
            .ok_or_else(local_output_read_error)?;
        let bytes = runtime
            .artifacts
            .read_range(&identity.sha256, offset, length)
            .map_err(|_| local_output_read_error())?;
        Ok(HarnessArtifactRange {
            artifact_id,
            offset,
            byte_count: bytes.len() as u64,
            total_bytes: identity.byte_count,
            data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        })
    })
    .await
    .map_err(|_| local_output_read_error())?
}

/// Page the bounded inline block manifest for one authenticated item.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_item_content_blocks(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    item_id: String,
    after_ordinal: Option<i64>,
    limit: Option<i64>,
) -> Result<HarnessContentBlockPage, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (blocks, has_more) = runtime
            .store
            .content_blocks_page(
                &user_id,
                &item_id,
                after_ordinal.unwrap_or(-1),
                limit.unwrap_or(64),
            )
            .map_err(ledger_error)?;
        Ok(HarnessContentBlockPage { blocks, has_more })
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

fn safe_export_name(value: &str) -> String {
    let name: String = value
        .chars()
        .filter(|character| {
            !character.is_control() && !matches!(character, '/' | '\\' | ':' | '\0')
        })
        .take(120)
        .collect();
    let name = name.trim().trim_matches('.');
    if name.is_empty() {
        "saved-output".into()
    } else {
        name.into()
    }
}

/// Export an authenticated artifact through a native save dialog. The
/// renderer supplies only an opaque artifact ID and a display name, never a
/// source or destination path.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_artifact_save_copy(
    app: AppHandle,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    artifact_id: String,
    suggested_name: String,
) -> Result<bool, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Save a copy")
        .set_file_name(safe_export_name(&suggested_name))
        .save_file(move |path| {
            let selected = path
                .map(|path| path.into_path().map_err(|_| local_output_read_error()))
                .transpose();
            let _ = sender.send(selected);
        });
    let Some(destination) = receiver.await.map_err(|_| local_output_read_error())?? else {
        return Ok(false);
    };

    let runtime = runtime.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        runtime
            .ensure_artifact_recovery()
            .map_err(|_| local_output_read_error())?;
        let identity = runtime
            .store
            .artifact_for_range_read(&user_id, &artifact_id)
            .map_err(|_| local_output_read_error())?
            .ok_or_else(local_output_read_error)?;
        runtime
            .artifacts
            .export_copy(&identity.sha256, &destination)
            .map_err(|_| local_output_read_error())?;
        Ok(true)
    })
    .await
    .map_err(|_| local_output_read_error())?
}

/// Open an authenticated artifact with its operating-system application.
/// Authorization and path resolution remain entirely in Rust.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_artifact_open_local(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    artifact_id: String,
) -> Result<(), ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        runtime
            .ensure_artifact_recovery()
            .map_err(|_| local_output_read_error())?;
        let identity = runtime
            .store
            .artifact_for_range_read(&user_id, &artifact_id)
            .map_err(|_| local_output_read_error())?
            .ok_or_else(local_output_read_error)?;
        runtime
            .artifacts
            .local_path(&identity.sha256)
            .map_err(|_| local_output_read_error())
    })
    .await
    .map_err(|_| local_output_read_error())??;

    #[cfg(target_os = "windows")]
    {
        return crate::windows_shell::open_path(path.as_os_str())
            .map_err(|_| local_output_read_error());
    }
    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        let program = "open";
        #[cfg(not(target_os = "macos"))]
        let program = "xdg-open";
        crate::operation::process::run(
            crate::operation::process::ProcessSpec::new(
                program,
                crate::operation::policy::FINITE_GIT,
            )
            .args([path.into_os_string()])
            .output_limit_bytes(64 * 1024),
            None,
        )
        .await
        .map(|_| ())
        .map_err(|_| local_output_read_error())
    }
}

/// One metadata-only page of the saved conversations in one worktree.
///
/// This is the browsing projection. It reads no transcript item, turn, tool
/// body, or artifact, so opening the Conversations list costs one bounded query
/// regardless of how much history a person has. The timeline is loaded only
/// when a conversation is opened.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_thread_conversation_page(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    thread_id: String,
    cursor: Option<String>,
    limit: Option<i64>,
) -> Result<ConversationListPage, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let store = runtime.inner().store.clone();
    let limit = limit.unwrap_or(CONVERSATION_PAGE_LIMIT);
    run_ledger(move || store.conversation_list_page(&user_id, &thread_id, cursor.as_deref(), limit))
        .await
}

/// Restore only the conversation selected by the thread's durable pointer.
///
/// This intentionally differs from `harness_thread_conversation_page`, which is
/// a browsing list. Worktree entry must not infer the active chat from
/// timestamp order because a thread may contain several harness conversations.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_thread_restore(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    thread_id: String,
) -> Result<HarnessThreadRestore, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    let conversation = tauri::async_runtime::spawn_blocking(move || {
        runtime.ensure_artifact_recovery()?;
        runtime
            .store
            .thread_last_active_restore(&user_id, &thread_id, 1_000)
            .map(|restore| {
                restore.map(|restore| HarnessConversationSnapshot {
                    binding: restore.binding,
                    items: restore.items,
                    turns: restore.turns,
                })
            })
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| {
        ServiceError::new(
            "workspace_unavailable",
            "The local workspace is unavailable.",
            true,
        )
    })?;
    Ok(HarnessThreadRestore { conversation })
}

/// Open one saved conversation from the Conversations list.
///
/// Selecting a conversation and painting it are one durable operation: this
/// claims the worktree's restore pointer and returns the transcript page in the
/// same store call. A restart therefore returns to the conversation the person
/// actually opened, and the renderer never paints a conversation the durable
/// pointer did not select.
///
/// Native resume is deliberately not part of this command. Saved history must
/// paint from SQLite before, and regardless of, a coding agent reconnecting.
#[tauri::command(rename_all = "snake_case")]
pub async fn harness_conversation_open(
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    auth: State<'_, Arc<crate::auth::AuthService>>,
    conversation_id: String,
) -> Result<HarnessConversationSnapshot, ServiceError> {
    let user_id = authenticated_user(&auth)?;
    let runtime = runtime.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        runtime.ensure_artifact_recovery().map_err(|_| {
            ServiceError::new(
                "workspace_unavailable",
                "The local workspace is unavailable.",
                true,
            )
        })?;
        runtime
            .store
            .open_conversation(&user_id, &conversation_id, 1_000)
            .map(|restore| HarnessConversationSnapshot {
                binding: restore.binding,
                items: restore.items,
                turns: restore.turns,
            })
            .map_err(ledger_error)
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Acquire a gate within `bound`, or give up.
///
/// `std::sync::Mutex` has no timed acquisition, and a UI-reachable command must
/// never wait on a contended lock without a bound. Polling is the boring option
/// and the right one here: the gate is held for crash recovery, contention is
/// rare, and the alternative is a new dependency for one call site.
fn acquire_until<T>(gate: &Mutex<T>, bound: Duration) -> Option<std::sync::MutexGuard<'_, T>> {
    let deadline = Instant::now() + bound;
    loop {
        match gate.try_lock() {
            Ok(guard) => return Some(guard),
            // A poisoned gate cannot be waited out; report it as unavailable.
            Err(std::sync::TryLockError::Poisoned(_)) => return None,
            Err(std::sync::TryLockError::WouldBlock) => {
                if Instant::now() >= deadline {
                    return None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }
}

/// A request whose outcome is unknown, as opposed to one the host answered.
///
/// The distinction is load-bearing: after a timeout the work may still be
/// running, so the caller must not claim it was cancelled, and any native
/// resource it creates afterwards has to be reclaimed.
pub const HARNESS_TIMEOUT_CODE: &str = "harness_request_timeout";

fn service_error(error: RequestError) -> ServiceError {
    let code = match error {
        RequestError::TimedOut => HARNESS_TIMEOUT_CODE,
        _ => "harness_request_failed",
    };
    ServiceError::new(code, error.user_message(), error.retryable())
}

/// Release a native session whose creation outcome we never learned.
///
/// A create or resume that times out may still succeed inside the host moments
/// later. Without this the vendor process stays bound to a conversation the
/// desktop has already marked failed, holding a worktree open for a session no
/// one will ever use. Best effort by design: if the host is gone its sessions
/// went with it, and local cleanup is all that remains.
async fn reclaim_unacknowledged_session(
    runtime: &Arc<HarnessHostRuntime>,
    user_id: &str,
    conversation_id: &str,
    error: &ServiceError,
) {
    if error.code != HARNESS_TIMEOUT_CODE {
        return;
    }
    let _ = runtime
        .request_if_running(
            user_id,
            HarnessRequest::SessionCloseRequest(SessionCloseRequest {
                op: "session.close".into(),
                session_id: conversation_id.to_owned(),
            }),
        )
        .await;
    runtime.forget_session(conversation_id);
}

fn local_output_read_error() -> ServiceError {
    ServiceError::new(
        "local_output_unavailable",
        "This local output is not available.",
        false,
    )
}

fn authenticated_user(auth: &crate::auth::AuthService) -> Result<String, ServiceError> {
    auth.current_user_id().ok_or_else(|| {
        ServiceError::new(
            "authentication_required",
            "Sign in to use coding agents.",
            false,
        )
    })
}

fn validate_harness_selection(
    harness_id: &str,
    model_id: Option<&str>,
) -> Result<(), ServiceError> {
    if harness_id.is_empty() || harness_id.len() > 128 {
        return Err(ServiceError::new(
            "invalid_harness",
            "Choose an available coding agent.",
            false,
        ));
    }
    if model_id.is_some_and(|model| model.is_empty() || model.len() > 256) {
        return Err(ServiceError::new(
            "invalid_model",
            "Choose a model offered by the coding agent.",
            false,
        ));
    }
    Ok(())
}

struct ExecutionScope {
    working_directory: String,
}

async fn owned_execution_scope(
    store: Arc<Store>,
    work: Arc<WorkService>,
    user_id: String,
    thread_id: String,
) -> Result<ExecutionScope, ServiceError> {
    tauri::async_runtime::spawn_blocking(move || {
        let thread = store
            .thread(&user_id, &thread_id)?
            .ok_or_else(|| "thread unavailable".to_string())?;
        let working_directory = match thread.kind {
            ThreadKind::Repository
                if thread.repository_id.is_some() && !thread.branch.is_empty() =>
            {
                thread.worktree_path
            }
            ThreadKind::WorkProject | ThreadKind::WorkInbox => work
                .resolve_execution_directory(&thread)
                .map(|path| path.to_string_lossy().into_owned())?,
            ThreadKind::Repository | ThreadKind::Ambient => {
                return Err("unsupported thread scope".to_string());
            }
        };
        Ok(ExecutionScope { working_directory })
    })
    .await
    .map_err(|_| ServiceError::internal())?
    .map_err(|_| {
        ServiceError::new(
            "workspace_unavailable",
            "This project is unavailable. Choose another project and try again.",
            false,
        )
    })
}

async fn run_ledger<T, F>(work: F) -> Result<T, ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, LedgerError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| ServiceError::internal())?
        .map_err(ledger_error)
}

fn ledger_error(error: LedgerError) -> ServiceError {
    match error {
        LedgerError::UnknownConversation | LedgerError::NotOwned => ServiceError::new(
            "conversation_unavailable",
            "This coding conversation is no longer available.",
            false,
        ),
        LedgerError::TooLarge { .. } => ServiceError::new(
            "content_too_large",
            "This content is too large to store in the conversation.",
            false,
        ),
        LedgerError::InvalidEvent(_) => ServiceError::internal(),
        LedgerError::Database(_) => ServiceError::new(
            "workspace_unavailable",
            "The local workspace is unavailable.",
            true,
        ),
    }
}

fn ensure_ready_binding(
    ready: &SessionReadyResult,
    expected_conversation_id: &str,
    expected_harness_id: &str,
) -> Result<(), ServiceError> {
    if ready.binding.session_id != expected_conversation_id
        || ready.binding.harness_id.0 != expected_harness_id
    {
        return Err(ServiceError::new(
            "harness_response_invalid",
            "The coding agent returned an invalid session.",
            true,
        ));
    }
    Ok(())
}

async fn mark_conversation_failed(store: Arc<Store>, user_id: String, conversation_id: String) {
    let _ = run_ledger(move || {
        store.set_conversation_state(
            &user_id,
            &conversation_id,
            ConversationState::Failed,
            chrono::Utc::now().timestamp(),
        )
    })
    .await;
}

async fn complete_failed_turn(store: Arc<Store>, turn_id: String) {
    let _ = run_ledger(move || {
        store.complete_turn(
            &turn_id,
            TurnTerminalState::Failed,
            chrono::Utc::now().timestamp(),
        )
    })
    .await;
}

fn unexpected_response() -> ServiceError {
    ServiceError::new(
        "harness_response_invalid",
        "The coding agent returned an invalid response.",
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::PublicUser;
    use crate::store::{Repository, Thread};

    struct TemporaryDirectory(PathBuf);

    impl TemporaryDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("exec-scope-test-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TemporaryDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// An unknown outcome and a reported failure are different facts.
    ///
    /// After a timeout the work may still be running, so the code must let the
    /// caller reclaim a native session that arrives late. User-facing copy is
    /// unchanged either way: the distinction is for the desktop, not the reader.
    #[test]
    fn bridge_errors_are_exposed_as_user_safe_service_errors() {
        let timed_out = service_error(RequestError::TimedOut);
        assert_eq!(timed_out.code, HARNESS_TIMEOUT_CODE);
        assert_eq!(
            timed_out.message,
            "The coding agent did not respond in time."
        );
        assert!(timed_out.retryable);

        let answered = service_error(RequestError::Failed(
            crate::harness_host::protocol::HarnessFailure {
                code: crate::harness_host::protocol::HarnessFailureCode::NotInstalled,
                message: "Codex is not installed.".into(),
                retryable: false,
            },
        ));
        assert_eq!(answered.code, "harness_request_failed");
        assert!(!answered.retryable);
    }

    #[test]
    fn command_history_uses_the_native_slash_token_not_the_internal_id() {
        assert_eq!(
            native_command_text("/compact", Some("focus on tests")).unwrap(),
            "/compact focus on tests"
        );
        assert_eq!(native_command_text("/compact", None).unwrap(), "/compact");
        assert!(native_command_text("claude:compact", None).is_err());
    }

    #[test]
    fn persistence_fault_classification_keeps_event_faults_session_scoped() {
        assert!(is_session_persistence_fault(&LedgerError::InvalidEvent(
            "bad turn correlation".into(),
        )));
        assert!(is_session_persistence_fault(&LedgerError::TooLarge {
            field: "payload_json",
            bytes: 1_000_000,
        }));
        assert!(!is_session_persistence_fault(&LedgerError::Database(
            "disk unavailable".into(),
        )));
    }

    fn insert_test_user(store: &Store) {
        store
            .upsert_user(&PublicUser {
                id: "user-1".into(),
                email: "person@example.com".into(),
                email_verified: true,
                display_name: "Person".into(),
                given_name: "Person".into(),
                family_name: String::new(),
                avatar_url: String::new(),
            })
            .unwrap();
    }

    #[tokio::test]
    async fn execution_scope_accepts_code_and_exact_managed_work_directories() {
        let temporary = TemporaryDirectory::new();
        let store = Arc::new(Store::open_in_memory().unwrap());
        insert_test_user(&store);
        let repository_path = temporary.0.join("repository");
        let worktree_path = temporary.0.join("worktree");
        std::fs::create_dir_all(&repository_path).unwrap();
        std::fs::create_dir_all(&worktree_path).unwrap();
        store
            .insert_repository(
                "user-1",
                &Repository {
                    id: "repository-1".into(),
                    name: "Repository".into(),
                    path: repository_path.to_string_lossy().into_owned(),
                    base_branch: "main".into(),
                    origin: "local".into(),
                    remote_url: None,
                    color: None,
                    avatar_url: None,
                    created_at: 1,
                    updated_at: 1,
                },
            )
            .unwrap();
        store
            .insert_thread(
                "user-1",
                &Thread {
                    id: "thread-1".into(),
                    repository_id: Some("repository-1".into()),
                    kind: ThreadKind::Repository,
                    title: "Code".into(),
                    branch: "main".into(),
                    worktree_path: worktree_path.to_string_lossy().into_owned(),
                    last_active: 1,
                    pinned: false,
                    created_at: 1,
                    updated_at: 1,
                    state: "active".into(),
                    archive_commit: None,
                    archived_at: None,
                },
            )
            .unwrap();

        let managed_root = temporary.0.join("work_scopes");
        let work = Arc::new(WorkService::new(managed_root.clone()).unwrap());
        let project_id = Uuid::new_v4().to_string();
        let project_path = managed_root.canonicalize().unwrap().join(&project_id);
        std::fs::create_dir_all(&project_path).unwrap();
        store
            .insert_work_project(
                "user-1",
                &Thread {
                    id: project_id.clone(),
                    repository_id: None,
                    kind: ThreadKind::WorkProject,
                    title: "Work".into(),
                    branch: String::new(),
                    worktree_path: project_path.to_string_lossy().into_owned(),
                    last_active: 1,
                    pinned: false,
                    created_at: 1,
                    updated_at: 1,
                    state: "active".into(),
                    archive_commit: None,
                    archived_at: None,
                },
                "Planning",
            )
            .unwrap();

        let code = owned_execution_scope(
            store.clone(),
            work.clone(),
            "user-1".into(),
            "thread-1".into(),
        )
        .await
        .unwrap();
        assert_eq!(code.working_directory, worktree_path.to_string_lossy());
        let managed = owned_execution_scope(store.clone(), work, "user-1".into(), project_id)
            .await
            .unwrap();
        assert_eq!(managed.working_directory, project_path.to_string_lossy());
    }

    #[tokio::test]
    async fn execution_scope_rejects_foreign_and_forged_work_projects() {
        let temporary = TemporaryDirectory::new();
        let store = Arc::new(Store::open_in_memory().unwrap());
        insert_test_user(&store);
        let work = Arc::new(WorkService::new(temporary.0.join("work_scopes")).unwrap());
        let project_id = Uuid::new_v4().to_string();
        let forged = temporary.0.join("outside");
        std::fs::create_dir_all(&forged).unwrap();
        store
            .insert_work_project(
                "user-1",
                &Thread {
                    id: project_id.clone(),
                    repository_id: None,
                    kind: ThreadKind::WorkProject,
                    title: "Forged".into(),
                    branch: String::new(),
                    worktree_path: forged.to_string_lossy().into_owned(),
                    last_active: 1,
                    pinned: false,
                    created_at: 1,
                    updated_at: 1,
                    state: "active".into(),
                    archive_commit: None,
                    archived_at: None,
                },
                "Planning",
            )
            .unwrap();

        assert!(owned_execution_scope(
            store.clone(),
            work.clone(),
            "user-1".into(),
            project_id.clone(),
        )
        .await
        .is_err());
        assert!(
            owned_execution_scope(store, work, "another-user".into(), project_id,)
                .await
                .is_err()
        );
    }
}
