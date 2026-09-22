//! Durable worker control for a root parent after daemon restart.

use exec_domain::reliability::ServiceError;
use exec_domain::store::Store;

use super::authorization::AuthorizedDelegation;
use super::authorization_input::optional_entry_ids;
use super::{denied, DelegatedActor, DelegationAuthority};

pub(super) fn authorize_root_operation(
    authority: &DelegationAuthority,
    store: &Store,
    actor: &DelegatedActor,
    name: &str,
    payload: serde_json::Value,
) -> Option<Result<AuthorizedDelegation, ServiceError>> {
    let result = match name {
        "run_list_workers" => list_workers(actor, payload),
        "run_delegation_status" => worker_status(authority, store, actor, payload),
        "orchestration_stop_worker" => stop_worker(authority, store, actor, payload),
        "orchestration_send_worker_message" => {
            send_worker_message(authority, store, actor, payload)
        }
        _ => return None,
    };
    Some(result)
}

fn list_workers(
    actor: &DelegatedActor,
    payload: serde_json::Value,
) -> Result<AuthorizedDelegation, ServiceError> {
    let since = optional_string(&payload, "since")?;
    let limit = optional_limit(&payload, "limit")?;
    exact_object_allow(&payload, &["thread_id", "since", "limit"])?;
    Ok(AuthorizedDelegation {
        payload: serde_json::json!({
            "thread_id": actor.thread_id,
            "since": since,
            "limit": limit,
        }),
        filter_status_to_worker: false,
    })
}

fn worker_status(
    authority: &DelegationAuthority,
    store: &Store,
    actor: &DelegatedActor,
    payload: serde_json::Value,
) -> Result<AuthorizedDelegation, ServiceError> {
    let worker_id = required_string(&payload, "worker_id")?;
    let acknowledged_entry_ids = optional_entry_ids(&payload, "acknowledged_entry_ids")?;
    exact_object_allow(
        &payload,
        &["worker_id", "thread_id", "acknowledged_entry_ids"],
    )?;
    controls_worker(authority, store, actor, &worker_id)
        .then_some(AuthorizedDelegation {
            payload: serde_json::json!({
                "thread_id": actor.thread_id,
                "worker_id": worker_id,
                "acknowledged_entry_ids": acknowledged_entry_ids,
            }),
            filter_status_to_worker: false,
        })
        .ok_or_else(denied)
}

fn stop_worker(
    authority: &DelegationAuthority,
    store: &Store,
    actor: &DelegatedActor,
    payload: serde_json::Value,
) -> Result<AuthorizedDelegation, ServiceError> {
    let worker_id = required_string(&payload, "worker_id")?;
    exact_object(&payload, &["worker_id"])?;
    controls_worker(authority, store, actor, &worker_id)
        .then_some(AuthorizedDelegation {
            payload: serde_json::json!({ "worker_id": worker_id }),
            filter_status_to_worker: false,
        })
        .ok_or_else(denied)
}

fn send_worker_message(
    authority: &DelegationAuthority,
    store: &Store,
    actor: &DelegatedActor,
    payload: serde_json::Value,
) -> Result<AuthorizedDelegation, ServiceError> {
    let worker_id = required_string(&payload, "worker_id")?;
    let text = required_string(&payload, "text")?;
    let question_id = optional_string(&payload, "question_id")?;
    exact_object_allow(&payload, &["worker_id", "text", "question_id"])?;
    controls_worker(authority, store, actor, &worker_id)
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

/// Prefer the current daemon's grant tree. After a restart, use only the
/// durable Run relation that binds this root parent to the requested worker.
fn controls_worker(
    authority: &DelegationAuthority,
    store: &Store,
    actor: &DelegatedActor,
    worker_id: &str,
) -> bool {
    if authority.controls_direct_child(store, actor, worker_id) {
        return true;
    }
    let parent_id = actor
        .conversation_id
        .as_deref()
        .unwrap_or(&actor.parent_conversation_id);
    store
        .worker_scope(&actor.principal.user_id, worker_id)
        .ok()
        .flatten()
        .is_some_and(|scope| {
            scope.thread_id == actor.thread_id && scope.parent_conversation_id == parent_id
        })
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

fn required_string(value: &serde_json::Value, key: &str) -> Result<String, ServiceError> {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.trim().is_empty() && value.len() <= 64 * 1024)
        .map(str::to_owned)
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

fn optional_limit(value: &serde_json::Value, key: &str) -> Result<Option<i64>, ServiceError> {
    match value.get(key) {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(number) => number
            .as_i64()
            .filter(|limit| (1..=100).contains(limit))
            .map(Some)
            .ok_or_else(denied),
    }
}
