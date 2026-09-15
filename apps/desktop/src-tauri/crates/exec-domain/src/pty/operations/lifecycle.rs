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
    if let Some(mut instance) = ptys.remove(&id) {
        emit_exit(events, &instance.owner, &id, &instance.thread_id, "closed");
        if let Err(error) = terminate_pty(&mut instance) {
            eprintln!("[pty] close did not confirm termination: {}", error.code);
        }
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
