//! Worker-scoped delegation capabilities for `execctl`.
//!
//! A capability is useful only for this daemon lifetime: its signing key and
//! issued-grant registry are in memory. Every request also rechecks the active
//! native session and durable worker attempt, so a stopped worker, account
//! switch, daemon restart, or explicit revoke ends access immediately.

mod authorization;
mod authorization_input;
mod root_authorization;
mod token;

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};

use exec_domain::harness_host::runtime::WorkerCapabilityRevoker;
use exec_domain::orchestration::delegation::{
    WorkerDelegationEnvironment, WorkerDelegationIdentity, WorkerDelegationIssuer,
    WorkerDelegationRequest,
};
use exec_domain::reliability::ServiceError;
use exec_domain::VerifiedPrincipal;
use uuid::Uuid;

use token::same_claims;

const CAPABILITY_TTL_MS: i64 = 60 * 60 * 1_000;
/// A root chat outlives a single worker: it plans, then implements, then
/// reviews. Its capability is capped generously rather than at the worker hour,
/// because the real lifetime is the chat's - closing it revokes the badge at
/// once through the shared conversation-scoped revoker.
const ROOT_CAPABILITY_TTL_MS: i64 = 12 * 60 * 60 * 1_000;
pub(super) const MAX_CAPABILITY_BYTES: usize = 8 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegatedActor {
    pub principal: VerifiedPrincipal,
    pub worker_id: String,
    pub generation: i64,
    pub run_id: String,
    pub thread_id: String,
    pub parent_conversation_id: String,
    pub conversation_id: Option<String>,
    pub may_delegate: bool,
    /// The top of the delegation tree: the Managed chat a person opened, rather
    /// than an admitted worker. A root actor is authorized against a live chat,
    /// not a worker attempt, and can never stop itself as a worker would.
    pub root: bool,
    capability_id: String,
    expires_at_ms: i64,
}

pub use authorization::AuthorizedDelegation;

pub struct DelegationAuthority {
    signing_key: [u8; 32],
    grants: Mutex<HashMap<String, DelegatedActor>>,
    children: Mutex<HashMap<ActorKey, HashSet<ActorKey>>>,
    endpoint: String,
    cap_path: Option<std::path::PathBuf>,
    execctl_directory: Option<String>,
}

#[derive(Clone, Eq, Hash, PartialEq)]
struct ActorKey {
    worker_id: String,
    generation: i64,
}

impl DelegationAuthority {
    pub fn new(socket_path: &Path, execctl_directory: Option<String>) -> Arc<Self> {
        let mut signing_key = [0; 32];
        signing_key[..16].copy_from_slice(Uuid::new_v4().as_bytes());
        signing_key[16..].copy_from_slice(Uuid::new_v4().as_bytes());
        let cap_path = socket_path.parent().map(|parent| parent.join("execd.cap"));
        Arc::new(Self {
            signing_key,
            grants: Mutex::new(HashMap::new()),
            children: Mutex::new(HashMap::new()),
            endpoint: socket_path.to_string_lossy().into_owned(),
            cap_path,
            execctl_directory,
        })
    }

    pub fn issuer(
        self: &Arc<Self>,
        principal: VerifiedPrincipal,
        parent: Option<DelegatedActor>,
    ) -> Arc<dyn WorkerDelegationIssuer> {
        Arc::new(RequestIssuer {
            authority: self.clone(),
            principal,
            parent,
        })
    }

    /// Mint the root capability for a Managed chat a person opened directly.
    ///
    /// This is not bound to an admitted worker, because the root chat is the
    /// top of the delegation tree: it carries `may_delegate` and a chat-shaped
    /// lifetime. Its authority is still fully re-checked on every call, and
    /// closing the chat revokes it at once through the conversation-scoped
    /// revoker. A minting failure is surfaced so the caller can degrade to a
    /// chat without delegation rather than block the chat from opening.
    pub fn issue_root(
        &self,
        principal: VerifiedPrincipal,
        thread_id: String,
        conversation_id: String,
    ) -> Result<WorkerDelegationEnvironment, ServiceError> {
        if principal.user_id.trim().is_empty() || !valid_root_scope(&thread_id, &conversation_id) {
            return Err(denied());
        }
        let now_ms = chrono::Utc::now().timestamp_millis();
        let actor = DelegatedActor {
            principal,
            // The chat's own id is the stable key for its grant and any children
            // it starts, mirroring how a worker keys on its worker id.
            worker_id: conversation_id.clone(),
            generation: 0,
            run_id: String::new(),
            thread_id,
            parent_conversation_id: conversation_id.clone(),
            conversation_id: Some(conversation_id),
            may_delegate: true,
            root: true,
            capability_id: Uuid::new_v4().to_string(),
            expires_at_ms: now_ms.saturating_add(ROOT_CAPABILITY_TTL_MS),
        };
        let token = self.sign(&actor)?;
        self.grants
            .lock()
            .map_err(|_| unavailable())?
            .insert(actor.capability_id.clone(), actor.clone());
        if let Some(cap_path) = &self.cap_path {
            let _ = std::fs::write(cap_path, &token);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(cap_path, std::fs::Permissions::from_mode(0o600));
            }
        }
        Ok(WorkerDelegationEnvironment {
            capability: token,
            daemon_endpoint: self.endpoint.clone(),
            execctl_directory: self.execctl_directory.clone(),
            // The root chat is the top of the delegation tree: it has a parent
            // nowhere to report to.
            worker: None,
        })
    }

    pub fn authenticate(&self, capability: &str, now_ms: i64) -> Option<DelegatedActor> {
        let claims = self.verify_token(capability)?;
        let grants = self.grants.lock().ok()?;
        let actor = grants.get(&claims.id)?;
        (actor.expires_at_ms > now_ms && same_claims(actor, &claims)).then(|| actor.clone())
    }

    pub fn revoke_worker(&self, worker_id: &str, generation: i64) {
        let key = ActorKey {
            worker_id: worker_id.to_owned(),
            generation,
        };
        if let Ok(mut grants) = self.grants.lock() {
            grants
                .retain(|_, actor| actor.worker_id != worker_id || actor.generation != generation);
        }
        if let Ok(mut children) = self.children.lock() {
            children.remove(&key);
            for descendants in children.values_mut() {
                descendants.remove(&key);
            }
        }
    }

    fn issue_for(
        &self,
        principal: VerifiedPrincipal,
        parent: Option<&DelegatedActor>,
        request: WorkerDelegationRequest,
    ) -> Result<WorkerDelegationEnvironment, ServiceError> {
        if request.user_id != principal.user_id || !valid_scope(&request) {
            return Err(denied());
        }
        let now_ms = chrono::Utc::now().timestamp_millis();
        let actor = DelegatedActor {
            principal,
            worker_id: request.worker_id,
            generation: request.generation,
            run_id: request.run_id,
            thread_id: request.thread_id,
            parent_conversation_id: request.parent_conversation_id,
            conversation_id: request.conversation_id,
            may_delegate: request.may_delegate,
            root: false,
            capability_id: Uuid::new_v4().to_string(),
            expires_at_ms: now_ms.saturating_add(CAPABILITY_TTL_MS),
        };
        let token = self.sign(&actor)?;
        self.grants
            .lock()
            .map_err(|_| unavailable())?
            .insert(actor.capability_id.clone(), actor.clone());
        if let Some(parent) = parent {
            self.children
                .lock()
                .map_err(|_| unavailable())?
                .entry(key_of(parent))
                .or_default()
                .insert(key_of(&actor));
        }
        Ok(WorkerDelegationEnvironment {
            capability: token,
            daemon_endpoint: self.endpoint.clone(),
            execctl_directory: self.execctl_directory.clone(),
            worker: Some(WorkerDelegationIdentity {
                worker_id: actor.worker_id.clone(),
                generation: actor.generation,
            }),
        })
    }

    fn is_live(&self, actor: &DelegatedActor, now_ms: i64) -> bool {
        self.grants
            .lock()
            .ok()
            .and_then(|grants| grants.get(&actor.capability_id).cloned())
            .is_some_and(|issued| issued == *actor && issued.expires_at_ms > now_ms)
    }

    fn is_child(&self, parent: &DelegatedActor, child_id: &str) -> bool {
        self.children
            .lock()
            .ok()
            .and_then(|children| children.get(&key_of(parent)).cloned())
            .is_some_and(|children| {
                children
                    .into_iter()
                    .any(|child| child.worker_id == child_id)
            })
    }
}

struct RequestIssuer {
    authority: Arc<DelegationAuthority>,
    principal: VerifiedPrincipal,
    parent: Option<DelegatedActor>,
}

impl WorkerDelegationIssuer for RequestIssuer {
    fn issue(
        &self,
        request: WorkerDelegationRequest,
    ) -> Result<WorkerDelegationEnvironment, ServiceError> {
        self.authority
            .issue_for(self.principal.clone(), self.parent.as_ref(), request)
    }

    fn revoke(&self, worker_id: &str, generation: i64) {
        self.authority.revoke_worker(worker_id, generation);
    }
}

impl WorkerCapabilityRevoker for DelegationAuthority {
    fn revoke_conversation(&self, conversation_id: &str) {
        let workers = self
            .grants
            .lock()
            .ok()
            .map(|grants| {
                grants
                    .values()
                    .filter(|actor| actor.conversation_id.as_deref() == Some(conversation_id))
                    .map(key_of)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for worker in workers {
            self.revoke_worker(&worker.worker_id, worker.generation);
        }
    }
}

fn key_of(actor: &DelegatedActor) -> ActorKey {
    ActorKey {
        worker_id: actor.worker_id.clone(),
        generation: actor.generation,
    }
}

fn valid_root_scope(thread_id: &str, conversation_id: &str) -> bool {
    [thread_id, conversation_id]
        .into_iter()
        .all(|value| !value.trim().is_empty() && value.len() <= 512)
}

fn valid_scope(request: &WorkerDelegationRequest) -> bool {
    [
        &request.worker_id,
        &request.run_id,
        &request.thread_id,
        &request.parent_conversation_id,
    ]
    .into_iter()
    .all(|value| !value.trim().is_empty() && value.len() <= 512)
        && request.generation > 0
        && request
            .conversation_id
            .as_ref()
            .is_none_or(|value| !value.is_empty() && value.len() <= 512)
}

pub(super) fn denied() -> ServiceError {
    ServiceError::new(
        "unauthorized",
        "This worker is not allowed to do that.",
        false,
    )
}

pub(super) fn unavailable() -> ServiceError {
    ServiceError::new("unavailable", "Exec could not prepare this worker.", true)
}

#[cfg(test)]
#[path = "delegation/scheduled_parent_tests.rs"]
mod scheduled_parent_tests;
#[cfg(test)]
#[path = "delegation/tests.rs"]
mod tests;
