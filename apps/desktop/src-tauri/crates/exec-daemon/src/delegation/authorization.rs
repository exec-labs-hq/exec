use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;
use exec_domain::VerifiedPrincipal;

use exec_domain::orchestration::delegation_policy::MAX_DELEGATION_DEPTH;

use super::authorization_input::optional_entry_ids;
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
        let org_mismatch = match (
            &current_principal.organization_id,
            &actor.principal.organization_id,
        ) {
            (Some(curr), Some(act)) => curr != act,
            _ => false,
        };
        if current_principal.user_id != actor.principal.user_id
            || org_mismatch
            || !self.is_live(actor, now_ms)
        {
            return Err(denied());
        }
        // A worker's authority is tied to a live, non-settled worker attempt. A
        // root chat has no worker attempt: it is the top of the tree, and its
        // liveness is the chat itself, re-checked by `is_live` and revoked on
        // close. So the worker-attempt gate applies only to workers.
        if !actor.root {
            store
                .worker_scope(&actor.principal.user_id, &actor.worker_id)
                .map_err(|_| denied())?
                .filter(|scope| {
                    scope.generation == actor.generation
                        && scope.run_id == actor.run_id
                        && scope.thread_id == actor.thread_id
                        && matches!(scope.attempt_state.as_str(), "admitting" | "running")
                        && (scope.conversation_id == actor.conversation_id
                            || (scope.attempt_state == "admitting"
                                && scope.conversation_id.is_none()))
                })
                .ok_or_else(denied)?;
        }
        self.authorize_operation(store, actor, name, payload)
    }

    fn authorize_operation(
        &self,
        store: &Store,
        actor: &DelegatedActor,
        name: &str,
        payload: serde_json::Value,
    ) -> Result<AuthorizedDelegation, ServiceError> {
        if actor.root {
            if let Some(result) = super::root_authorization::authorize_root_operation(
                self,
                store,
                actor,
                name,
                payload.clone(),
            ) {
                return result;
            }
        }
        match name {
            "orchestration_get_thread" => {
                exact_object(&payload, &[])?;
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({ "thread_id": actor.thread_id }),
                    // A worker sees only its own subtree; the root orchestrator
                    // sees the whole thread it is coordinating.
                    filter_status_to_worker: !actor.root,
                })
            }
            "orchestration_delegation_catalog" => {
                let role_id = optional_string(&payload, "role_id")?;
                exact_object_allow(&payload, &["role_id", "thread_id"])?;
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({
                        "thread_id": actor.thread_id,
                        "role_id": role_id,
                    }),
                    filter_status_to_worker: false,
                })
            }
            "run_delegation_status" => {
                let requested_worker_id =
                    optional_string(&payload, "worker_id")?.filter(|id| id != "self");
                let acknowledged_entry_ids =
                    optional_entry_ids(&payload, "acknowledged_entry_ids")?;
                exact_object_allow(
                    &payload,
                    &["worker_id", "thread_id", "acknowledged_entry_ids"],
                )?;
                if requested_worker_id
                    .as_deref()
                    .is_some_and(|id| id != actor.worker_id)
                {
                    return Err(denied());
                }
                let worker_id = actor.worker_id.clone();
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({
                        "thread_id": actor.thread_id,
                        "worker_id": worker_id,
                        "acknowledged_entry_ids": acknowledged_entry_ids,
                    }),
                    // This endpoint already contains exactly one scoped worker,
                    // unlike the run-shaped `orchestration_get_thread` response.
                    filter_status_to_worker: false,
                })
            }
            // Only a worker can end itself; a root chat is ended by the person
            // closing it, never by an `execctl` self-stop.
            "orchestration_stop_worker" if !actor.root => {
                if payload
                    .as_object()
                    .is_some_and(|o| o.contains_key("worker_id"))
                {
                    let worker_id = required_string(&payload, "worker_id")?;
                    let worker_id = if worker_id == "self" {
                        actor.worker_id.clone()
                    } else {
                        worker_id
                    };
                    exact_object(&payload, &["worker_id"])?;
                    if worker_id != actor.worker_id
                        && !self.controls_direct_child(store, actor, &worker_id)
                    {
                        return Err(denied());
                    }
                    return Ok(AuthorizedDelegation {
                        payload: serde_json::json!({ "worker_id": worker_id }),
                        filter_status_to_worker: false,
                    });
                }
                exact_object(&payload, &[])?;
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({ "worker_id": actor.worker_id }),
                    filter_status_to_worker: false,
                })
            }
            "orchestration_start_worker" => {
                self.require_orchestrator(store, actor)?;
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
            "orchestration_start_delegated_worker" => {
                self.require_orchestrator(store, actor)?;
                let role_id = required_string(&payload, "role_id")?;
                let task = required_string(&payload, "task")?;
                exact_object_allow(
                    &payload,
                    &[
                        "role_id",
                        "task",
                        "title",
                        "requested_agent_id",
                        "idempotency_key",
                        "thread_id",
                        "thread",
                    ],
                )?;
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({
                        "parent_conversation_id": actor
                            .conversation_id
                            .as_deref()
                            .unwrap_or(&actor.parent_conversation_id),
                        "thread_id": actor.thread_id,
                        "role_id": role_id,
                        "task": task,
                        "title": payload.get("title"),
                        "requested_agent_id": payload.get("requested_agent_id"),
                        "idempotency_key": payload.get("idempotency_key"),
                    }),
                    filter_status_to_worker: false,
                })
            }
            "orchestration_send_worker_message" => {
                let worker_id = required_string(&payload, "worker_id")?;
                let text = required_string(&payload, "text")?;
                let question_id = optional_string(&payload, "question_id")?;
                exact_object_allow(&payload, &["worker_id", "text", "question_id"])?;
                self.controls_direct_child(store, actor, &worker_id)
                    .then_some(AuthorizedDelegation {
                        payload: serde_json::json!({
                            "worker_id": worker_id,
                            "text": text,
                            "question_id": question_id,
                        }),
                        filter_status_to_worker: false,
                    })
                    .ok_or_else(denied)
            }
            "orchestration_report_worker" if !actor.root => {
                let worker_id = optional_string(&payload, "worker_id")?
                    .filter(|worker_id| worker_id != "self")
                    .unwrap_or_else(|| actor.worker_id.clone());
                let generation = optional_i64(&payload, "generation")?.unwrap_or(actor.generation);
                let summary = required_string(&payload, "summary")?;
                let artifact = optional_string(&payload, "artifact")?;
                let request_id = optional_string(&payload, "request_id")?;
                let kind = optional_string(&payload, "kind")?;
                exact_object_allow(
                    &payload,
                    &[
                        "worker_id",
                        "generation",
                        "summary",
                        "artifact",
                        "request_id",
                        "kind",
                    ],
                )?;
                if worker_id != actor.worker_id || generation != actor.generation {
                    return Err(denied());
                }
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({
                        "worker_id": worker_id,
                        "generation": generation,
                        "summary": summary,
                        "artifact": artifact,
                        "request_id": request_id,
                        "kind": kind,
                    }),
                    filter_status_to_worker: false,
                })
            }
            "orchestration_ask_parent" if !actor.root => {
                let worker_id = optional_string(&payload, "worker_id")?
                    .filter(|worker_id| worker_id != "self")
                    .unwrap_or_else(|| actor.worker_id.clone());
                let generation = optional_i64(&payload, "generation")?.unwrap_or(actor.generation);
                let question = required_string(&payload, "question")?;
                let request_id = optional_string(&payload, "request_id")?;
                exact_object_allow(
                    &payload,
                    &["worker_id", "generation", "question", "request_id"],
                )?;
                if worker_id != actor.worker_id || generation != actor.generation {
                    return Err(denied());
                }
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({
                        "worker_id": worker_id,
                        "generation": generation,
                        "question": question,
                        "request_id": request_id,
                    }),
                    filter_status_to_worker: false,
                })
            }
            _ => Err(denied()),
        }
    }

    /// Delegation is a durable authority class, not an in-memory boolean or
    /// a role display name. A restarted daemon therefore reaches the same
    /// answer as a live one, and a leaf cannot gain child-start authority by
    /// replaying an old capability.
    fn require_orchestrator(
        &self,
        store: &Store,
        actor: &DelegatedActor,
    ) -> Result<(), ServiceError> {
        if !actor.may_delegate {
            return Err(denied());
        }
        let (run_id, parent_worker_id) = if actor.root {
            let conversation_id = actor
                .conversation_id
                .as_deref()
                .unwrap_or(&actor.parent_conversation_id);
            let control = store
                .control_run_for_conversation(
                    &actor.principal.user_id,
                    &actor.thread_id,
                    conversation_id,
                )
                .map_err(|_| denied())?
                .ok_or_else(denied)?;
            (control.run_id, control.worker_id)
        } else {
            let worker = store
                .live_file_channel_worker(&actor.run_id, &actor.worker_id)
                .map_err(|_| denied())?
                .filter(|worker| {
                    worker.generation == actor.generation
                        && worker.role
                            == exec_domain::store::orchestration::WorkerRole::Orchestrator
                })
                .ok_or_else(denied)?;
            (worker.run_id, worker.worker_id)
        };
        let depth = store
            .worker_depth(&run_id, &parent_worker_id)
            .map_err(|_| denied())?
            .ok_or_else(denied)?;
        if depth >= MAX_DELEGATION_DEPTH {
            return Err(ServiceError::new(
                "depth_exceeded",
                "This worker cannot start another level of work.",
                false,
            ));
        }
        Ok(())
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

fn exact_object_allow(value: &serde_json::Value, allowed: &[&str]) -> Result<(), ServiceError> {
    let Some(object) = value.as_object() else {
        return Err(denied());
    };
    object
        .keys()
        .all(|key| allowed.contains(&key.as_str()))
        .then_some(())
        .ok_or_else(denied)
}

fn optional_string(value: &serde_json::Value, key: &str) -> Result<Option<String>, ServiceError> {
    match value.get(key) {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(serde_json::Value::String(text))
            if !text.trim().is_empty() && text.len() <= 64 * 1024 =>
        {
            Ok(Some(text.clone()))
        }
        _ => Err(denied()),
    }
}

fn optional_i64(value: &serde_json::Value, key: &str) -> Result<Option<i64>, ServiceError> {
    match value.get(key) {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(number) => number.as_i64().map(Some).ok_or_else(denied),
    }
}

fn required_string(value: &serde_json::Value, key: &str) -> Result<String, ServiceError> {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.trim().is_empty() && value.len() <= 64 * 1024)
        .map(str::to_owned)
        .ok_or_else(denied)
}
