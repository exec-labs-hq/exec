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
            "orchestration_get_delegation_status" => {
                let requested_worker_id = optional_string(&payload, "worker_id")?;
                let acknowledged_entry_ids = optional_entry_ids(&payload, "acknowledged_entry_ids")?;
                exact_object_allow(&payload, &["worker_id", "thread_id", "acknowledged_entry_ids"])?;
                let worker_id = if actor.root {
                    let worker_id = requested_worker_id.ok_or_else(denied)?;
                    if !self.is_child(actor, &worker_id) {
                        return Err(denied());
                    }
                    worker_id
                } else {
                    if requested_worker_id.as_deref().is_some_and(|id| id != actor.worker_id) {
                        return Err(denied());
                    }
                    actor.worker_id.clone()
                };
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
                if payload.as_object().is_some_and(|o| o.contains_key("worker_id")) {
                    let worker_id = required_string(&payload, "worker_id")?;
                    exact_object(&payload, &["worker_id"])?;
                    if worker_id != actor.worker_id && !self.is_child(actor, &worker_id) {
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
            // A root parent stops a child it started; mailbox cleanup revokes
            // the child grant. Self-stop via root stays forbidden.
            "orchestration_stop_worker" if actor.root => {
                let worker_id = required_string(&payload, "worker_id")?;
                exact_object(&payload, &["worker_id"])?;
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({ "worker_id": worker_id }),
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
            "orchestration_start_delegated_worker" if actor.may_delegate => {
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
                exact_object(&payload, &["worker_id", "text"])?;
                self.is_child(actor, &worker_id)
                    .then_some(AuthorizedDelegation {
                        payload: serde_json::json!({ "worker_id": worker_id, "text": text }),
                        filter_status_to_worker: false,
                    })
                    .ok_or_else(denied)
            }
            "orchestration_report_worker" if !actor.root => {
                let worker_id = required_string(&payload, "worker_id")?;
                let generation = payload
                    .get("generation")
                    .and_then(serde_json::Value::as_i64)
                    .ok_or_else(denied)?;
                let summary = required_string(&payload, "summary")?;
                exact_object_allow(&payload, &["worker_id", "generation", "summary", "artifact"])?;
                if worker_id != actor.worker_id || generation != actor.generation {
                    return Err(denied());
                }
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({
                        "worker_id": worker_id,
                        "generation": generation,
                        "summary": summary,
                        "artifact": payload.get("artifact"),
                    }),
                    filter_status_to_worker: false,
                })
            }
            "orchestration_ask_parent" if !actor.root => {
                let worker_id = required_string(&payload, "worker_id")?;
                let generation = payload
                    .get("generation")
                    .and_then(serde_json::Value::as_i64)
                    .ok_or_else(denied)?;
                let question = required_string(&payload, "question")?;
                exact_object(&payload, &["worker_id", "generation", "question"])?;
                if worker_id != actor.worker_id || generation != actor.generation {
                    return Err(denied());
                }
                Ok(AuthorizedDelegation {
                    payload: serde_json::json!({
                        "worker_id": worker_id,
                        "generation": generation,
                        "question": question,
                    }),
                    filter_status_to_worker: false,
                })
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

fn optional_entry_ids(value: &serde_json::Value, key: &str) -> Result<Vec<String>, ServiceError> {
    let Some(raw) = value.get(key) else {
        return Ok(Vec::new());
    };
    let Some(entries) = raw.as_array() else {
        return Err(denied());
    };
    if entries.len() > 100 {
        return Err(denied());
    }
    let mut seen = std::collections::BTreeSet::new();
    let mut result = Vec::with_capacity(entries.len());
    for entry in entries {
        let Some(entry_id) = entry.as_str() else {
            return Err(denied());
        };
        if uuid::Uuid::parse_str(entry_id).is_err() || !seen.insert(entry_id) {
            return Err(denied());
        }
        result.push(entry_id.to_owned());
    }
    Ok(result)
}

fn required_string(value: &serde_json::Value, key: &str) -> Result<String, ServiceError> {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.trim().is_empty() && value.len() <= 64 * 1024)
        .map(str::to_owned)
        .ok_or_else(denied)
}
