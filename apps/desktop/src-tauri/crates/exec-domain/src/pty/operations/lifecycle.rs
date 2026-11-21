//! PTY resize and close operations.

use super::super::*;

pub fn resize(
    subscriber: SubscriberId,
    id: String,
    cols: u16,
    rows: u16,
    manager: &PtyManager,
) -> Result<(), ServiceError> {
    let ptys = ptys(manager)?;
    match ptys.get(&id) {
        Some(instance) => {
            ensure_owner(instance, &subscriber)?;
            instance.master.resize(normalize_size(cols, rows))
        }
        .map_err(|_| {
            pty_error(
                "terminal_resize_failed",
                "The terminal size could not be updated.",
                true,
            )
        }),
        None => Err(pty_error(
            "terminal_not_found",
            "This terminal is no longer running.",
            true,
        )),
    }
}

/// How long a sync waits for the terminal's emitter to answer.
const SYNC_TIMEOUT: Duration = Duration::from_secs(2);

/// Where a terminal's stream stands, and the recent output behind that point.
///
/// `start..end` are absolute stream offsets of `replay`. A `pty-sync` event carrying `nonce` and
/// `end` is emitted in the stream at exactly that point, so a window that was already listening
/// knows which of the events it received are inside `replay` and which come after it.
#[derive(Debug, Serialize)]
pub struct PtySync {
    pub start: u64,
    pub end: u64,
    /// Base64 of the replay bytes.
    pub replay: String,
}

pub fn sync(
    subscriber: SubscriberId,
    id: String,
    nonce: String,
    manager: &PtyManager,
) -> Result<PtySync, ServiceError> {
    if nonce.is_empty() || nonce.len() > output::MAX_SYNC_NONCE_BYTES {
        return Err(pty_error(
            "invalid_request",
            "The request could not be read.",
            false,
        ));
    }
    let output = {
        let ptys = ptys(manager)?;
        let instance = ptys.get(&id).ok_or_else(|| {
            pty_error(
                "terminal_not_found",
                "This terminal is no longer running.",
                true,
            )
        })?;
        ensure_owner(instance, &subscriber)?;
        instance.output.clone().ok_or_else(|| {
            pty_error(
                "terminal_unavailable",
                "This terminal cannot be joined.",
                false,
            )
        })?
    };
    let (reply, window) = sync_channel(1);
    output.send(Output::Sync { nonce, reply }).map_err(|_| {
        pty_error(
            "terminal_not_found",
            "This terminal is no longer running.",
            true,
        )
    })?;
    let window = window.recv_timeout(SYNC_TIMEOUT).map_err(|_| {
        pty_error(
            "terminal_sync_timeout",
            "The terminal did not respond. Try again.",
            true,
        )
    })?;
    Ok(PtySync {
        start: window.start,
        end: window.end,
        replay: STANDARD.encode(window.bytes),
    })
}

pub fn close(
    events: &dyn EventSink,
    subscriber: SubscriberId,
    id: String,
    manager: &PtyManager,
) -> Result<(), ServiceError> {
    let mut ptys = ptys(manager)?;
    if let Some(instance) = ptys.get(&id) {
        ensure_owner(instance, &subscriber)?;
    }
    if let Some(instance) = ptys.get_mut(&id) {
        terminate_pty(instance)?;
    }
    let retired = ptys.remove(&id);
    drop(ptys);
    if let Some(instance) = retired {
        emit_exit(events, &instance.owner, &id, &instance.thread_id, "closed");
    }
    Ok(())
}

pub fn close_thread(
    context: &AppContext,
    subscriber: SubscriberId,
    thread_id: String,
    manager: &PtyManager,
) -> Result<(), ServiceError> {
    let user_id = context
        .principal()
        .current_principal()
        .map(|principal| principal.user_id)
        .ok_or_else(|| {
            pty_error(
                "authentication_required",
                "Sign in to start a terminal for this repository.",
                false,
            )
        })?;
    close_thread_ptys(
        context.events().as_ref(),
        manager,
        &user_id,
        &thread_id,
        Some(&subscriber),
    )
}

/// Archive cleanup is intentionally independent of any renderer window.
pub fn close_thread_ptys_for_archive(
    events: &dyn EventSink,
    manager: &PtyManager,
    user_id: &str,
    thread_id: &str,
) -> Result<(), ServiceError> {
    close_thread_ptys(events, manager, user_id, thread_id, None)
}

fn close_thread_ptys(
    events: &dyn EventSink,
    manager: &PtyManager,
    user_id: &str,
    thread_id: &str,
    owner: Option<&SubscriberId>,
) -> Result<(), ServiceError> {
    let instances = {
        let mut ptys = manager.ptys.lock().map_err(|_| ServiceError::internal())?;
        let ids = ptys
            .iter()
            .filter(|(_, instance)| {
                instance.thread_id == thread_id
                    && instance.user_id == user_id
                    && owner.is_none_or(|owner| instance.owner == *owner)
            })
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
        ids.into_iter()
            .filter_map(|id| ptys.remove(&id).map(|instance| (id, instance)))
            .collect::<Vec<_>>()
    };

    let mut failures = Vec::new();
    for (id, mut instance) in instances {
        if terminate_pty(&mut instance).is_err() {
            failures.push((id, instance));
            continue;
        }
        emit_exit(events, &instance.owner, &id, &instance.thread_id, "closed");
    }
    if !failures.is_empty() {
        let mut ptys = manager.ptys.lock().map_err(|_| ServiceError::internal())?;
        for (id, instance) in failures {
            ptys.insert(id, instance);
        }
        return Err(pty_error(
            "terminal_still_running",
            "An active terminal could not be stopped. Try again.",
            true,
        ));
    }
    Ok(())
}
