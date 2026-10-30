//! Revoke every prior-account capability and fence pending/live session starts atomically.
use exec_domain::auth_session::{AccountError, AccountLease};
use exec_domain::store::Store;

pub(super) fn except(store: &Store, active: Option<&AccountLease>) -> Result<(), AccountError> {
    let mut connection = store
        .lock_connection()
        .map_err(|_| AccountError::Unavailable)?;
    let transaction = connection
        .transaction()
        .map_err(|_| AccountError::Unavailable)?;
    let now = chrono::Utc::now().timestamp_millis();
    let user = active.map(|a| a.user_id.as_str());
    let epoch = active
        .map(|a| i64::try_from(a.epoch))
        .transpose()
        .map_err(|_| AccountError::Invalid)?
        .unwrap_or(0);
    transaction
        .execute(
            "UPDATE mcp_conversation_capabilities SET revoked_at_ms=?1
         WHERE revoked_at_ms IS NULL AND (?2 IS NULL OR user_id<>?2 OR issued_at_ms<?3)",
            (now, user, epoch),
        )
        .map_err(|_| AccountError::Unavailable)?;
    transaction.execute(
        "UPDATE agent_start_requests
         SET stop_requested_at_ms=?1, lease_epoch=lease_epoch+1,
             state=CASE WHEN state IN ('prompted','failed') THEN state ELSE 'failed' END,
             reason_code=CASE WHEN state IN ('prompted','failed') THEN reason_code ELSE 'cancelled' END,
             closed_at_ms=CASE WHEN state='accepted' THEN COALESCE(closed_at_ms,?1) ELSE closed_at_ms END,
             updated_at_ms=?1
         WHERE closed_at_ms IS NULL AND stop_requested_at_ms IS NULL AND (?2 IS NULL OR user_id<>?2 OR created_at_ms<?3)",
        (now, user, epoch)
    ).map_err(|_| AccountError::Unavailable)?;
    transaction
        .commit()
        .map_err(|_| AccountError::Unavailable)?;
    drop(connection);
    store
        .close_all_external_sessions(now)
        .map_err(|_| AccountError::Unavailable)?;
    Ok(())
}
