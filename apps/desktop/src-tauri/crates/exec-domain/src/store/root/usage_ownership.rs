//! Account ownership checks held under the caller's existing SQLite lock.
use super::*;

pub(super) fn session(
    connection: &rusqlite::Connection,
    session: &NewRealtimeSession<'_>,
) -> Result<(), String> {
    if let Some(id) = session.conversation_id {
        owned(
            connection,
            "SELECT user_id FROM conversations WHERE id=?1",
            id,
            session.user_id,
            "conversation",
        )?;
    }
    if let Some(id) = session.predecessor_id {
        existing_session(connection, session.user_id, id)?;
    }
    same_owner_if_present(
        connection,
        "SELECT user_id FROM realtime_sessions WHERE id=?1",
        session.id,
        session.user_id,
    )
}

pub(super) fn existing_session(
    connection: &rusqlite::Connection,
    user: &str,
    id: &str,
) -> Result<(), String> {
    owned(
        connection,
        "SELECT user_id FROM realtime_sessions WHERE id=?1",
        id,
        user,
        "session",
    )
}

pub(super) fn usage(
    connection: &rusqlite::Connection,
    usage: &NewUsageEvent<'_>,
) -> Result<(), String> {
    if let Some(id) = usage.realtime_session_id {
        existing_session(connection, usage.user_id, id)?;
    }
    if let Some(id) = usage.thread_id {
        owned(
            connection,
            "SELECT user_id FROM threads WHERE id=?1",
            id,
            usage.user_id,
            "thread",
        )?;
    }
    same_owner_if_present(
        connection,
        "SELECT user_id FROM usage_events WHERE request_id=?1",
        usage.request_id,
        usage.user_id,
    )
}

fn owner(
    connection: &rusqlite::Connection,
    query: &str,
    id: &str,
) -> Result<Option<String>, String> {
    connection
        .query_row(query, params![id], |row| row.get(0))
        .optional()
        .map_err(db_error)
}

fn owned(
    connection: &rusqlite::Connection,
    query: &str,
    id: &str,
    user: &str,
    kind: &str,
) -> Result<(), String> {
    match owner(connection, query, id)? {
        Some(actual) if actual == user => Ok(()),
        None => Err(format!("unknown {kind} '{id}'")),
        _ => Err("This record is unavailable.".into()),
    }
}

fn same_owner_if_present(
    connection: &rusqlite::Connection,
    query: &str,
    id: &str,
    user: &str,
) -> Result<(), String> {
    if owner(connection, query, id)?.is_some_and(|actual| actual != user) {
        return Err("This record is unavailable.".into());
    }
    Ok(())
}
