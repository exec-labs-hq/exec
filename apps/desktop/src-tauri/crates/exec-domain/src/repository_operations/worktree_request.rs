//! Stable identity for a retried `start_create_worktree`.
//!
//! A caller-supplied request UUID maps to one thread id (128 bits of a hash of
//! user and request). The original arguments live in an immutable
//! `worktree_creation_requests` row, so a later thread rename cannot make a
//! different request look like a replay. While the first attempt runs, a
//! bounded process-local map anchors its operation for concurrent retries.
//! A crash between `git worktree add` and the thread insert keeps today's
//! `worktree_conflict` refusal; it never duplicates.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use sha2::{Digest, Sha256};

use super::worktree_request_store::{reserve_row, Row};
use super::*;

type Key = (String, String);

/// Concurrent unfinished creations one account may hold.
pub(super) const MAX_IN_FLIGHT_PER_USER: usize = 16;
const MAX_IN_FLIGHT_TOTAL: usize = 64;

struct Entry {
    repository_id: String,
    title: String,
    snapshot: Option<OperationSnapshot>,
}

static IN_FLIGHT: LazyLock<Mutex<HashMap<Key, Entry>>> = LazyLock::new(Default::default);

#[cfg(test)]
#[path = "worktree_request_capacity_tests.rs"]
mod capacity_tests;

/// Removes the in-flight entry when the attempt reaches any terminal exit.
pub(super) struct Reservation(Key);

impl Drop for Reservation {
    fn drop(&mut self) {
        if let Ok(mut map) = IN_FLIGHT.lock() {
            map.remove(&self.0);
        }
    }
}

pub(super) enum Admission {
    Proceed(Reservation),
    Replay(OperationSnapshot),
}

fn conflict() -> ServiceError {
    safe_error(
        "request_conflict",
        "This request was already used for a different workspace.",
        false,
    )
}

/// `wt-` plus 32 hex characters: the first 128 bits of SHA-256(user, request).
pub(super) fn stable_thread_id(user_id: &str, request_id: &str) -> Result<String, ServiceError> {
    let request = uuid::Uuid::parse_str(request_id)
        .map_err(|_| safe_error("invalid_request", "The request id is not valid.", false))?;
    if request.to_string() != request_id {
        return Err(safe_error(
            "invalid_request",
            "The request id is not valid.",
            false,
        ));
    }
    let digest = Sha256::digest(format!("{user_id}\n{request}"));
    let hex: String = digest[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(format!("wt-{hex}"))
}

fn reserve_slot(
    key: &Key,
    repository_id: &str,
    title: &str,
) -> Result<Option<OperationSnapshot>, ServiceError> {
    let mut map = IN_FLIGHT.lock().map_err(|_| db_error())?;
    reserve_slot_in(&mut map, key, repository_id, title)
}

fn reserve_slot_in(
    map: &mut HashMap<Key, Entry>,
    key: &Key,
    repository_id: &str,
    title: &str,
) -> Result<Option<OperationSnapshot>, ServiceError> {
    if let Some(entry) = map.get(key) {
        if entry.repository_id != repository_id || entry.title != title {
            return Err(conflict());
        }
        return match entry.snapshot.clone() {
            Some(snapshot) => Ok(Some(snapshot)),
            None => Err(safe_error(
                "request_in_progress",
                "The workspace is still being prepared.",
                true,
            )),
        };
    }
    if map.len() >= MAX_IN_FLIGHT_TOTAL
        || map.keys().filter(|(user, _)| *user == key.0).count() >= MAX_IN_FLIGHT_PER_USER
    {
        return Err(safe_error(
            "worktree_requests_busy",
            "Too many workspaces are being prepared. Try again in a moment.",
            true,
        ));
    }
    map.insert(
        key.clone(),
        Entry {
            repository_id: repository_id.into(),
            title: title.into(),
            snapshot: None,
        },
    );
    Ok(None)
}

/// Reserve the request, or replay the earlier attempt for the same destination.
/// `title` is the caller's trimmed original title, never the stored thread title.
pub(super) async fn admit(
    operations: &dyn Operations,
    store: &Arc<Store>,
    user_id: &str,
    request_id: &str,
    repository_id: &str,
    thread_id: &str,
    title: &str,
) -> Result<Admission, ServiceError> {
    let key = (user_id.to_string(), request_id.to_string());
    if let Some(snapshot) = reserve_slot(&key, repository_id, title)? {
        return Ok(Admission::Replay(snapshot));
    }
    let reservation = Reservation(key);
    let wanted = Row {
        repository_id: repository_id.into(),
        title: title.into(),
        thread_id: thread_id.into(),
    };
    let (row_store, user, request) = (store.clone(), user_id.to_string(), request_id.to_string());
    let (row, thread) = tokio::task::spawn_blocking(move || {
        let row = reserve_row(&row_store, &user, &request, &wanted)?;
        let thread = row_store
            .thread(&user, &row.thread_id)
            .map_err(|_| db_error())?;
        Ok::<_, ServiceError>((row, thread))
    })
    .await
    .map_err(|_| db_error())??;
    if row.repository_id != repository_id || row.title != title || row.thread_id != thread_id {
        return Err(conflict());
    }
    let Some(thread) = thread else {
        return Ok(Admission::Proceed(reservation));
    };
    if thread.repository_id.as_deref() != Some(repository_id) || thread.state != "active" {
        return Err(conflict());
    }
    let (mut snapshot, _) = accept(
        operations,
        OperationKind::CreateWorktree,
        Some(thread.worktree_path.clone()),
        "Thread workspace created.",
    )?;
    finish_success(
        operations,
        &snapshot.id,
        &thread,
        "Thread workspace created.",
    );
    snapshot.state = OperationState::Succeeded;
    snapshot.phase = "complete".into();
    snapshot.message = "Thread workspace created.".into();
    snapshot.result = serde_json::to_value(&thread).ok();
    Ok(Admission::Replay(snapshot))
}

/// Record the accepted operation so a concurrent retry replays it.
pub(super) fn attach(reservation: &Reservation, snapshot: &OperationSnapshot) {
    if let Ok(mut map) = IN_FLIGHT.lock() {
        if let Some(entry) = map.get_mut(&reservation.0) {
            entry.snapshot = Some(snapshot.clone());
        }
    }
}

/// Test hook: hold `count` unfinished slots for `user_id`.
#[cfg(test)]
pub(super) fn hold_slots_for_test(user_id: &str, count: usize) -> Vec<Reservation> {
    (0..count)
        .map(|index| {
            let key = (user_id.to_string(), format!("held-{index}"));
            reserve_slot(&key, "repository", "held").expect("slot");
            Reservation(key)
        })
        .collect()
}
