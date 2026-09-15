use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;
use exec_domain::VerifiedPrincipal;

use super::{denied, DelegatedActor, DelegationAuthority};

/// Request authorization after the bearer has been authenticated.
pub struct AuthorizedDelegation {
    pub payload: serde_json::Value,
    pub filter_status_to_worker: bool,
}

impl DelegationAuthority {
    pub fn authorize(
        &self,
        actor: &DelegatedActor,
        current_principal: &VerifiedPrincipal,
        store: &Store,
        name: &str,
        payload: serde_json::Value,
        now_ms: i64,
    ) -> Result<AuthorizedDelegation, ServiceError> {
        if current_principal != &actor.principal || !self.is_live(actor, now_ms) {
            return Err(denied());
        }
        store
            .worker_scope(&actor.principal.user_id, &actor.worker_id)
            .map_err(|_| denied())?
            .filter(|scope| {
                scope.generation == actor.generation
                    && scope.run_id == actor.run_id
                    && scope.thread_id == actor.thread_id
                    && matches!(scope.attempt_state.as_str(), "admitting" | "running")
                    && (scope.conversation_id == actor.conversation_id
                        || (scope.attempt_state == "admitting" && scope.conversation_id.is_none()))
            })
            .ok_or_else(denied)?;
        self.authorize_operation(actor, name, payload)
    }

    fn authorize_operation(
        &self,
        actor: &DelegatedActor,
        name: &str,
        payload: serde_json::Value,
    ) -> Result<AuthorizedDelegation, ServiceError> {
        match name {
            "orchestration_get_thread" => {
                exact_object(&payload, &[])?;
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({ "thread_id": actor.thread_id }),
                    filter_status_to_worker: true,
                })
            }
            "orchestration_stop_worker" => {
                exact_object(&payload, &[])?;
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({ "worker_id": actor.worker_id }),
                    filter_status_to_worker: false,
                })
            }
            "orchestration_start_worker" if actor.may_delegate => {
                let role_id = required_string(&payload, "role_id")?;
                let task = required_string(&payload, "task")?;
                exact_object(&payload, &["role_id", "task"])?;
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({
                        "parent_conversation_id": actor
                            .conversation_id
                            .as_deref()
                            .unwrap_or(&actor.parent_conversation_id),
                        "thread_id": actor.thread_id,
                        "role_id": role_id,
                        "task": task,
                    }),
                    filter_status_to_worker: false,
                })
            }
            "orchestration_send_worker_message" => {
                let worker_id = required_string(&payload, "worker_id")?;
                let text = required_string(&payload, "text")?;
                exact_object(&payload, &["worker_id", "text"])?;
                self.is_child(actor, &worker_id)
                    .then_some(AuthorizedDelegation {
                        payload: serde_json::json!({ "worker_id": worker_id, "text": text }),
                        filter_status_to_worker: false,
                    })
                    .ok_or_else(denied)
            }
            _ => Err(denied()),
        }
    }
}

fn exact_object(value: &serde_json::Value, keys: &[&str]) -> Result<(), ServiceError> {
    let Some(object) = value.as_object() else {
        return Err(denied());
    };
    (object.len() == keys.len() && keys.iter().all(|key| object.contains_key(*key)))
        .then_some(())
        .ok_or_else(denied)
}

fn required_string(value: &serde_json::Value, key: &str) -> Result<String, ServiceError> {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.trim().is_empty() && value.len() <= 64 * 1024)
        .map(str::to_owned)
        .ok_or_else(denied)
}
