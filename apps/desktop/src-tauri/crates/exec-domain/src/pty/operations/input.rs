//! Owned terminal input and continuation handover.

use super::super::*;

pub fn write(
    subscriber: SubscriberId,
    id: String,
    data: String,
    manager: &PtyManager,
) -> Result<(), ServiceError> {
    if data.is_empty() {
        return Ok(());
    }
    let writer: Arc<Mutex<Box<dyn Write + Send>>> = {
        let ptys = ptys(manager)?;
        let instance = ptys.get(&id).ok_or_else(|| {
            pty_error(
                "terminal_not_found",
                "This terminal is no longer running.",
                true,
            )
        })?;
        ensure_owner(instance, &subscriber)?;
        instance.writer.clone()
    };
    let mut guard = writer.lock().map_err(|_| ServiceError::internal())?;
    guard.write_all(data.as_bytes()).map_err(|_| {
        pty_error(
            "terminal_write_failed",
            "Input could not be sent to the terminal.",
            true,
        )
    })
}

/// Type a redeemed terminal-session handover into its owner-scoped PTY.
pub fn write_agent_prompt(
    subscriber: SubscriberId,
    id: String,
    ticket_id: String,
    manager: &PtyManager,
    user_id: &str,
    sessions: &crate::agent_sessions::AgentSessionService,
) -> Result<(), ServiceError> {
    let ticket = sessions
        .take_continuation(user_id, &ticket_id)
        .ok_or_else(continuation_unavailable)?;
    if !matches!(
        ticket.destination,
        crate::agent_sessions::ContinuationDestination::Terminal(_)
    ) {
        return Err(continuation_unavailable());
    }
    write(
        subscriber,
        id,
        terminal_prompt_keystrokes(&ticket.prompt),
        manager,
    )
}

fn continuation_unavailable() -> ServiceError {
    pty_error(
        "continuation_unavailable",
        "This session could not be continued. Try again.",
        false,
    )
}

fn terminal_prompt_keystrokes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pending_space = false;
    for character in text.chars() {
        if character.is_control() || character == ' ' {
            pending_space = !out.is_empty();
            continue;
        }
        if pending_space {
            out.push(' ');
            pending_space = false;
        }
        out.push(character);
    }
    out
}
