//! Everything a session start does to the machine, over the real Store, Git,
//! and Harness Host.
//!
//! The state machine in `exec_domain::sessions` decides the order and survives
//! crashes. This file only performs one effect at a time, and each one is safe
//! to repeat.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::harness_host::runtime::{
    close_conversation_for_archive, create_thread_conversation_with_capability,
    send_conversation_text, HarnessHostRuntime,
};
use exec_domain::loops::failure::PauseCode;
use exec_domain::paths::{allocate_worktree_path, VisibleRoots};
use exec_domain::reliability::ServiceError;
use exec_domain::sessions::effects::{
    PromptState, Reservation, ResolvedBase, SessionEffects, SpawnRequest, StartFailure,
    WorktreeCheck,
};
use exec_domain::sessions::requirements::supports_exec_mcp;
use exec_domain::sessions::spec::AgentStartSpec;
use exec_domain::sessions::worker::CancelToken;
use exec_domain::store::ledger::ContentOrigin;
use exec_domain::store::{Store, Thread, ThreadKind};
use exec_domain::tasks::TaskService;
use exec_domain::{Clock, SystemClock};

use super::workspace;

/// How long Exec waits for the coding agent to take its first message.
const PROMPT_WAIT: Duration = Duration::from_secs(60);

pub(crate) struct DaemonSessionEffects {
    pub(crate) accounts: Arc<crate::accounts::AccountAuthority>,
    pub(crate) store: Arc<Store>,
    pub(crate) harness: Arc<HarnessHostRuntime>,
    pub(crate) sandbox: Arc<crate::sandbox::SandboxManager>,
    pub(crate) tasks: Arc<TaskService>,
    pub(crate) runtime: tokio::runtime::Handle,
    pub(crate) roots: VisibleRoots,
    pub(crate) clock: Arc<SystemClock>,
}

fn internal(error: impl std::fmt::Display) -> StartFailure {
    StartFailure::new(PauseCode::InternalError, error.to_string())
}

/// A Harness Host refusal, in the words of the pause taxonomy.
fn host_failure(error: ServiceError, fallback: PauseCode) -> StartFailure {
    let code = match error.code.as_str() {
        "harness_unavailable" | "unsupported_capability" => PauseCode::AgentUnavailable,
        _ => fallback,
    };
    StartFailure::new(code, format!("{}: {}", error.code, error.message))
}

impl DaemonSessionEffects {
    fn repository(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<exec_domain::store::Repository, StartFailure> {
        self.store
            .repository(user_id, repository_id)
            .map_err(internal)?
            .ok_or_else(|| {
                StartFailure::new(PauseCode::RepositoryUnavailable, "the project was removed")
            })
    }
}

impl exec_domain::auth_session::AuthSessionPort for DaemonSessionEffects {
    fn current_account(
        &self,
    ) -> Result<
        Option<exec_domain::auth_session::AccountLease>,
        exec_domain::auth_session::AccountError,
    > {
        self.accounts.current_account()
    }
}

#[path = "effects/implementation.rs"]
mod implementation;
#[path = "effects/sandbox_hooks.rs"]
mod sandbox_hooks;
