//! Portable Harness Host runtime and its explicit host capabilities.

use std::sync::Arc;

use crate::event_sink::{EventSink, NullEventSink};

mod admission;
mod archive;
pub mod artifact_support;
mod background_liveness;
mod canvas_admission;
mod canvas_binding;
mod canvas_cleanup;
mod canvas_control;
mod canvas_live;
mod canvas_lookup;
mod canvas_open;
mod canvas_slots;
mod canvas_types;
mod common;
mod configuration;
mod content_abort;
mod content_close;
mod content_open;
mod conversation_create;
mod conversation_planning;
mod conversation_request;
mod conversation_send;
mod conversation_start;
mod diagnostics;
mod document_decisions;
mod durable_stop;
mod events;
mod health_supervisor;
mod host_retirement;
mod idle_reaper;
mod inventory;
mod lifecycle;
mod native_close;
mod observer;
pub mod operations;
#[cfg(test)]
#[path = "personal_configured_start_tests.rs"]
mod personal_configured_start_tests;
mod personal_draft_start;
mod personal_history;
mod personal_prompt;
mod reconciliation;
mod requests;
mod resume;
mod resume_capability;
mod resume_prepared;
mod scoped_session_control;
mod scoped_session_open;
mod scopes;
mod send_claim;
mod session_support;
mod settlement;
mod support;
#[cfg(feature = "test-support")]
pub mod test_support;
mod types;
pub mod user_mcp;
mod user_mcp_admission;
mod user_mcp_caller;
pub use user_mcp_admission::require_caller as require_user_mcp_caller;
pub use user_mcp_caller::UserMcpCaller;

use background_liveness::BackgroundLiveness;
use common::*;
use events::{
    content_failure, content_finalized, emit_persistence_failure, emit_storage_health,
    validate_content_identity,
};
use inventory::*;
use resume_capability::*;
use scopes::*;
use session_support::*;
use settlement::*;

pub use archive::{
    close_conversation_after_attachment, close_conversation_for_archive,
    close_thread_sessions_for_archive,
};
pub use canvas_binding::{CanvasBinding, CleanupLedger, CloseClaim};
pub use canvas_control::close_canvas_session;
pub use canvas_live::{respond_canvas_session, send_canvas_session_text};
pub use canvas_open::{open_canvas_session, CanvasOpenRequest};
pub use canvas_types::{
    canvas_harness_verified, CanvasEffectGate, CanvasMcpCapabilityPort, CanvasMcpGrantRequest,
    CanvasPhase, CanvasRetained, CanvasStartControl, NoCanvasMcp, CANVAS_HARNESS_SUPPORT,
};
pub use conversation_create::{
    create_thread_conversation_with_capability, create_thread_conversation_with_id,
};
pub use conversation_request::create_requested_conversation;
pub use conversation_send::{send_admitted_conversation_text, send_conversation_text};
pub use diagnostics::HarnessTranscriptDiagnostics;
pub use document_decisions::{respond_document_session, DocumentDecision, PendingDocumentDecision};
pub use durable_stop::{
    acknowledge_conversation_for_durable_stop, close_conversation_for_durable_stop,
};
pub use events::{
    classify_session_persistence_fault, is_fatal_session_persistence_fault,
    is_session_persistence_fault, is_turn_local_persistence_fault, SessionFaultScope,
};
pub use reconciliation::{schedule_native_reconciliation, text_with_pasted_attachment_paths};
pub use resume::{
    ensure_harness_session_connected, resume_harness_session, resume_harness_session_serialized,
};
pub use resume_prepared::resume_admitted_session;
pub use scoped_session_control::{
    close_scoped_session, interrupt_scoped_session, read_scoped_session_output,
    send_scoped_session_text, send_scoped_session_text_with_effort,
};
pub use scoped_session_open::open_scoped_session;
pub use support::{HARNESS_CAPACITY_CODE, HARNESS_TIMEOUT_CODE};
pub use types::{
    ConversationAttachmentKey, HarnessArtifactRange, HarnessContentBlockPage,
    HarnessConversationSnapshot, HarnessHostRuntime, HarnessPersistenceFailure,
    HarnessStorageHealth, HarnessThreadRestore, PastedTextArtifact, PastedTextAttachmentInput,
    RuntimeState, ScopedSessionKind, ScopedSessionOwnership, ScopedSessionSignal,
    ThreadAdmissionKey, ARTIFACT_GRANT_TTL_SECONDS, HARNESS_EVENT, HARNESS_PERSISTENCE_FAILURE,
    HARNESS_RESYNCHRONISE, HARNESS_STORAGE_HEALTH, MAX_ACTIVE_SCOPED_SESSIONS,
    MAX_PASTED_TEXT_ATTACHMENTS, RETIRED_SCOPED_SESSIONS,
};

use observer::RuntimeEventObserver;
use support::*;

use configuration::{probe_configuration, validate_configuration_ids, validate_executable_path};

/// Reads a native credential without exposing the credential store to domain
/// workflows. Values are used only to construct the supervised child process
/// environment and are never written to the Store or emitted as events.
pub trait HarnessSecrets: Send + Sync {
    fn user_mcp_config(&self, _user_id: &str) -> Result<Option<String>, ServiceError> {
        Ok(None)
    }
    fn set_user_mcp_config(&self, _user_id: &str, _config: &str) -> Result<(), ServiceError> {
        Err(user_mcp::unavailable())
    }
    /// A read made when a chat or terminal starts, not at Settings. It must never show an
    /// access prompt, and an item that would need one reads as absent. The default suits
    /// stores that never prompt.
    fn user_mcp_config_unprompted(&self, user_id: &str) -> Result<Option<String>, ServiceError> {
        self.user_mcp_config(user_id)
    }

    fn harness_api_key(&self, user_id: &str, harness_id: &str) -> Result<Option<String>, String>;

    /// Persists a provider credential at the native boundary.
    ///
    /// The portable runtime controls validation, restart ordering, and the
    /// follow-up inventory refresh. The desktop capability owns the keychain
    /// itself, keeping credentials out of durable domain state and events.
    fn set_harness_api_key(
        &self,
        user_id: &str,
        harness_id: &str,
        api_key: Option<&str>,
    ) -> Result<(), ServiceError>;
}

/// Records a fixed, non-sensitive admission classification at the host edge.
pub trait HarnessRequestDiagnostics: Send + Sync {
    fn request_admitted(&self);
}

/// Capability set required by the portable runtime.
///
/// This is intentionally not an application context: the runtime receives only
/// event delivery, secret lookup, and a fixed diagnostic signal. Principal
/// verification stays in command or wire adapters.
#[derive(Clone)]
pub struct HarnessRuntimeCapabilities {
    pub events: Arc<dyn EventSink>,
    pub secrets: Arc<dyn HarnessSecrets>,
    pub request_diagnostics: Arc<dyn HarnessRequestDiagnostics>,
    /// Canvas grant issue/revoke. `NoCanvasMcp` refuses to issue.
    pub canvas_mcp: Arc<dyn CanvasMcpCapabilityPort>,
}

impl HarnessRuntimeCapabilities {
    pub fn detached() -> Self {
        Self {
            events: Arc::new(NullEventSink),
            secrets: Arc::new(NoHarnessSecrets),
            request_diagnostics: Arc::new(NoHarnessRequestDiagnostics),
            canvas_mcp: Arc::new(NoCanvasMcp),
        }
    }
}

struct NoHarnessSecrets;

impl HarnessSecrets for NoHarnessSecrets {
    fn harness_api_key(&self, _: &str, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }

    fn set_harness_api_key(&self, _: &str, _: &str, _: Option<&str>) -> Result<(), ServiceError> {
        Err(ServiceError::new(
            "keychain_unavailable",
            "The system keychain is unavailable. Try again after unlocking it.",
            true,
        ))
    }
}

struct NoHarnessRequestDiagnostics;

impl HarnessRequestDiagnostics for NoHarnessRequestDiagnostics {
    fn request_admitted(&self) {}
}

#[cfg(test)]
mod archived_snapshot_tests;
#[cfg(test)]
mod canvas_tests;
#[cfg(test)]
mod conversation_request_tests;
#[cfg(test)]
mod file_policy_tests;
#[cfg(test)]
mod plan_mode_session_tests;
#[cfg(test)]
mod resume_capability_tests;
#[cfg(test)]
mod startup_cleanup_tests;
#[cfg(test)]
mod tests;
