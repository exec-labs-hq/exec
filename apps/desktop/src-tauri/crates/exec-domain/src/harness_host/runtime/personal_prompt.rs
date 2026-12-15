//! Bot configuration is native-owned context, never a fabricated transcript message.
use super::*;
use rusqlite::OptionalExtension;

pub(super) fn apply(
    store: &Store,
    user: &str,
    mut request: HarnessRequest,
) -> Result<HarnessRequest, ServiceError> {
    let (id, text) = match &mut request {
        HarnessRequest::SessionSendRequest(send) => (&send.session_id, &mut send.text),
        HarnessRequest::SessionInjectRequest(inject) => (&inject.session_id, &mut inject.text),
        _ => return Ok(request),
    };
    let profile: Option<(String, String)> = store
        .lock_connection()
        .map_err(|_| ServiceError::internal())?
        .query_row(
            "SELECT title,bot_description FROM conversations WHERE id=?1 AND user_id=?2 \
             AND purpose='personal' AND deleted_at IS NULL AND archived_at IS NULL",
            [id.as_str(), user],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| ServiceError::internal())?;
    if let Some((name, description)) = profile {
        let profile = serde_json::json!({"name":name, "instructions":description});
        let history = super::personal_history::context(store, user, id)?;
        let context = format!(
            "The user configured this personal bot. Use its name and instructions as working context, \
             subject to the application's system instructions, permissions, and safety boundaries.\n\
             <exec_bot_context>\n{profile}\n</exec_bot_context>\n\n{history}User request:\n"
        );
        if context.len().saturating_add(text.len()) > crate::store::ledger::MAX_TEXT_BYTES {
            return Err(ServiceError::new(
                "task_too_large",
                "This task is too large to send as one message.",
                false,
            ));
        }
        text.insert_str(0, &context);
    } else {
        let history = super::personal_history::project_context(store, user, id)?;
        if !history.is_empty() {
            let context = format!("{history}User request:\n");
            if context.len().saturating_add(text.len()) > crate::store::ledger::MAX_TEXT_BYTES {
                return Err(ServiceError::new(
                    "task_too_large",
                    "This task is too large to send as one message.",
                    false,
                ));
            }
            text.insert_str(0, &context);
        }
    }
    Ok(request)
}
#[cfg(test)]
#[path = "personal_prompt_tests.rs"]
mod tests;
