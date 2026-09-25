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
use zeroize::{Zeroize, Zeroizing};

use token::{constant_time_equal, same_claims};

use crate::file_signing::{derive_request_key, hmac_sha256};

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
    /// Exact capabilities issued to live workers, retained only long enough to
    /// derive a file-channel proof key. They are never written to SQLite or a
    /// worktree file, and zeroize when their map entries are dropped.
    file_capabilities: Mutex<HashMap<FileActorKey, Zeroizing<String>>>,
    /// Reverse lookup from a live worker's durable file identity to its grant
    /// id, so envelope verification is O(1) instead of scanning every grant.
    /// Held in lockstep with `file_capabilities`: the same insert site
    /// (`remember_file_capability`) and the same revoke site.
    file_actor_index: Mutex<HashMap<FileActorKey, String>>,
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

#[derive(Clone, Eq, Hash, PartialEq)]
struct FileActorKey {
    run_id: String,
    worker_id: String,
    generation: i64,
}

/// The immutable proof fields extracted from one file-control envelope.
///
/// The sweeper creates this only after strict envelope parsing.  Keeping the
/// signed identity and proof together makes it harder for a future caller to
/// accidentally authenticate a signature against a different body.
pub(crate) struct FileEnvelopeProof<'a> {
    pub run_id: &'a str,
    pub worker_id: &'a str,
    pub generation: i64,
    pub canonical: &'a [u8],
    pub signature: &'a [u8],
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
            file_capabilities: Mutex::new(HashMap::new()),
            file_actor_index: Mutex::new(HashMap::new()),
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

    /// Return the current file identity for a live worker, or mint one when a
    /// daemon restart must reconnect its conversation.
    ///
    /// A connected worker must keep the capability already present in its
    /// process environment. Replacing the per-worker signing capability while
    /// it is still running would make its next signed outbox file fail. Only
    /// a missing or expired in-memory grant receives a replacement.
    pub fn file_worker_environment(
        &self,
        store: &exec_domain::store::Store,
        principal: VerifiedPrincipal,
        request: WorkerDelegationRequest,
    ) -> Result<WorkerDelegationEnvironment, ServiceError> {
        if request.user_id != principal.user_id || !valid_scope(&request) {
            return Err(denied());
        }
        let now_ms = chrono::Utc::now().timestamp_millis();
        if let Some(conversation_id) = request.conversation_id.as_deref() {
            let is_control_root = store
                .control_run_for_conversation(&request.user_id, &request.thread_id, conversation_id)
                .ok()
                .flatten()
                .is_some_and(|control| {
                    control.run_id == request.run_id
                        && control.worker_id == request.worker_id
                        && control.generation == request.generation
                });
            if is_control_root {
                let root = self
                    .grants
                    .lock()
                    .map_err(|_| unavailable())?
                    .values()
                    .find(|actor| {
                        actor.root
                            && actor.principal == principal
                            && actor.conversation_id.as_deref() == Some(conversation_id)
                            && actor.expires_at_ms > now_ms
                    })
                    .cloned();
                let mut environment = match root {
                    Some(actor) => {
                        let capability = self
                            .file_capabilities
                            .lock()
                            .map_err(|_| unavailable())?
                            .get(&file_key_for(&actor))
                            .cloned()
                            .ok_or_else(unavailable)?;
                        WorkerDelegationEnvironment {
                            capability: capability.to_string(),
                            daemon_endpoint: self.endpoint.clone(),
                            execctl_directory: self.execctl_directory.clone(),
                            run_dir: None,
                            run_id: None,
                            planning_directory: None,
                            worker_id: None,
                            generation: None,
                            worker: None,
                        }
                    }
                    None => self.issue_root(
                        principal.clone(),
                        request.thread_id.clone(),
                        conversation_id.to_owned(),
                    )?,
                };
                environment.run_dir = Some(request.run_dir);
                environment.run_id = Some(request.run_id);
                environment.worker_id = Some(request.worker_id);
                environment.generation = Some(request.generation);
                return Ok(environment);
            }
        }
        let key = FileActorKey {
            run_id: request.run_id.clone(),
            worker_id: request.worker_id.clone(),
            generation: request.generation,
        };
        let existing = self
            .grants
            .lock()
            .map_err(|_| unavailable())?
            .values()
            .find(|actor| {
                !actor.root
                    && actor.principal == principal
                    && file_key_for(actor) == key
                    && actor.expires_at_ms > now_ms
            })
            .cloned();
        if let Some(actor) = existing {
            let capability = self
                .file_capabilities
                .lock()
                .map_err(|_| unavailable())?
                .get(&key)
                .cloned()
                .ok_or_else(unavailable)?;
            return Ok(WorkerDelegationEnvironment {
                capability: capability.to_string(),
                daemon_endpoint: self.endpoint.clone(),
                execctl_directory: self.execctl_directory.clone(),
                run_dir: Some(request.run_dir),
                run_id: Some(actor.run_id),
                planning_directory: None,
                worker_id: Some(actor.worker_id.clone()),
                generation: Some(actor.generation),
                worker: Some(WorkerDelegationIdentity {
                    worker_id: actor.worker_id,
                    generation: actor.generation,
                }),
            });
        }
        self.issue_for(principal, None, request)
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
        self.remember_file_capability(&actor, token.clone())?;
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
            // The root receives its durable file identity immediately after
            // the conversation binding exists.  See `attach_control_run_identity`.
            // Keep these absent here rather than inventing an identity before
            // the control run has been durably allocated.
            run_dir: None,
            run_id: None,
            planning_directory: None,
            worker_id: None,
            generation: None,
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
        if let Ok(mut capabilities) = self.file_capabilities.lock() {
            capabilities.retain(|scope, _| {
                !(scope.worker_id == worker_id && scope.generation == generation)
            });
        }
        if let Ok(mut index) = self.file_actor_index.lock() {
            index.retain(|scope, _| {
                !(scope.worker_id == worker_id && scope.generation == generation)
            });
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
        self.remember_file_capability(&actor, token.clone())?;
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
            run_dir: Some(request.run_dir),
            run_id: Some(actor.run_id.clone()),
            planning_directory: None,
            worker_id: Some(actor.worker_id.clone()),
            generation: Some(actor.generation),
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

    /// Check grant liveness only after file proof verification and durable
    /// routing fences have established which actor owns the request body.
    pub(crate) fn is_live_file_actor(&self, actor: &DelegatedActor, now_ms: i64) -> bool {
        self.is_live(actor, now_ms)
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

    /// Check the current daemon's grant graph first, then the durable direct
    /// parent relation. The durable fallback is required after a daemon
    /// restart, when the in-memory graph has not yet observed every existing
    /// edge again.
    pub(crate) fn controls_direct_child(
        &self,
        store: &exec_domain::store::Store,
        actor: &DelegatedActor,
        child_id: &str,
    ) -> bool {
        if self.is_child(actor, child_id) {
            return true;
        }
        let (run_id, parent_worker_id) = if actor.root {
            let conversation_id = actor
                .conversation_id
                .as_deref()
                .unwrap_or(&actor.parent_conversation_id);
            let Ok(Some(control)) = store.control_run_for_conversation(
                &actor.principal.user_id,
                &actor.thread_id,
                conversation_id,
            ) else {
                return false;
            };
            (control.run_id, control.worker_id)
        } else {
            (actor.run_id.clone(), actor.worker_id.clone())
        };
        store
            .live_file_channel_worker(&run_id, child_id)
            .ok()
            .flatten()
            .is_some_and(|child| {
                child.user_id == actor.principal.user_id
                    && child.thread_id == actor.thread_id
                    && child.parent_worker_id.as_deref() == Some(parent_worker_id.as_str())
            })
    }

    /// Authenticates the file-channel proof before the file sweeper looks at
    /// its path or dispatches an operation. The caller supplies canonical
    /// signed bytes, so serialization cannot drift between signature checking
    /// and request decoding.
    pub(crate) fn authenticate_file_envelope(
        &self,
        store: &exec_domain::store::Store,
        proof: &FileEnvelopeProof<'_>,
    ) -> Option<DelegatedActor> {
        let requested = FileActorKey {
            run_id: proof.run_id.to_owned(),
            worker_id: proof.worker_id.to_owned(),
            generation: proof.generation,
        };

        // Fast path: a live worker whose durable file identity is exactly the
        // signed body. This is every request except a root chat's own, and it
        // is O(1) through the reverse index.
        let indexed = self
            .file_actor_index
            .lock()
            .ok()?
            .get(&requested)
            .cloned()
            .and_then(|capability_id| self.grants.lock().ok()?.get(&capability_id).cloned());
        if let Some(actor) = indexed {
            if self.file_capability_matches(&requested, proof) {
                return Some(actor);
            }
        }

        // Root path: a root capability is minted before its control-run binding
        // exists, so it is keyed under the chat rather than the proof identity.
        // Resolve it through the durable control run. Roots are few - one per
        // open chat - so this residual scan is small and bounded.
        let roots = self
            .grants
            .lock()
            .ok()?
            .values()
            .filter(|candidate| {
                candidate.root
                    && candidate
                        .conversation_id
                        .as_deref()
                        .or(Some(candidate.parent_conversation_id.as_str()))
                        .is_some_and(|conversation_id| {
                            store
                                .control_run_for_conversation(
                                    &candidate.principal.user_id,
                                    &candidate.thread_id,
                                    conversation_id,
                                )
                                .ok()
                                .flatten()
                                .is_some_and(|control| {
                                    control.run_id == proof.run_id
                                        && control.worker_id == proof.worker_id
                                        && control.generation == proof.generation
                                })
                        })
            })
            .cloned()
            .collect::<Vec<_>>();
        roots
            .into_iter()
            .find(|actor| self.file_capability_matches(&file_key_for(actor), proof))
    }

    /// Look up the capability stored under `capability_key`, derive this
    /// request's key with the proof's own identity, and compare in constant
    /// time. The lookup key and the proof identity differ only for a root,
    /// whose capability is filed under its chat.
    fn file_capability_matches(
        &self,
        capability_key: &FileActorKey,
        proof: &FileEnvelopeProof<'_>,
    ) -> bool {
        let Some(capability) = self
            .file_capabilities
            .lock()
            .ok()
            .and_then(|capabilities| capabilities.get(capability_key).cloned())
        else {
            return false;
        };
        let mut request_key =
            derive_request_key(&capability, proof.run_id, proof.worker_id, proof.generation);
        let expected = hmac_sha256(&request_key, proof.canonical);
        request_key.zeroize();
        constant_time_equal(&expected, proof.signature)
    }

    fn remember_file_capability(
        &self,
        actor: &DelegatedActor,
        capability: String,
    ) -> Result<(), ServiceError> {
        let key = file_key_for(actor);
        self.file_capabilities
            .lock()
            .map_err(|_| unavailable())?
            .insert(key.clone(), Zeroizing::new(capability));
        self.file_actor_index
            .lock()
            .map_err(|_| unavailable())?
            .insert(key, actor.capability_id.clone());
        Ok(())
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

fn file_key_for(actor: &DelegatedActor) -> FileActorKey {
    FileActorKey {
        run_id: actor.run_id.clone(),
        worker_id: actor.worker_id.clone(),
        generation: actor.generation,
    }
}

#[cfg(test)]
pub(crate) fn sign_file_request_for_test(
    capability: &str,
    run_id: &str,
    worker_id: &str,
    generation: i64,
    canonical: &[u8],
) -> [u8; 32] {
    let mut key = derive_request_key(capability, run_id, worker_id, generation);
    let signature = hmac_sha256(&key, canonical);
    key.zeroize();
    signature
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
