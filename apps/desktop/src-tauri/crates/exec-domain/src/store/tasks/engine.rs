//! The personal-only exception to immutable project conversation bindings.
use rusqlite::{params, TransactionBehavior};

use super::{PersonalIdentity, PersonalIdentityError};
use crate::store::Store;

impl Store {
    /// Caller owns attachment and send admission. Identity and all ledger rows stay in place.
    pub fn update_personal_engine(
        &self,
        user: &str,
        id: &str,
        harness: &str,
        model: Option<&str>,
    ) -> Result<PersonalIdentity, PersonalIdentityError> {
        let current = self.personal_identity(user, id)?;
        if current.harness_id == harness && current.model_id.as_deref() == model {
            return Ok(current);
        }
        let mut db = self
            .lock_connection()
            .map_err(|_| PersonalIdentityError::Failed)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE conversations SET harness_id=?1,selected_model_id=?2,native_session_id=NULL,\
             adapter_version=NULL,state='idle',entity_version=entity_version+1,\
             bot_engine_context_sequence=(SELECT COALESCE(MAX(sequence),0) FROM conversation_items WHERE conversation_id=?3) \
             WHERE id=?3 AND user_id=?4 AND purpose='personal' AND deleted_at IS NULL AND archived_at IS NULL \
             AND EXISTS(SELECT 1 FROM threads WHERE threads.id=conversations.thread_id AND threads.user_id=?4 \
               AND threads.kind='task' AND threads.state='active' AND threads.deleted_at IS NULL)",
            params![harness, model, id, user],
        )?;
        if changed != 1 {
            return Err(PersonalIdentityError::Unavailable);
        }
        tx.commit()?;
        drop(db);
        self.personal_identity(user, id)
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn personal_engine_change_keeps_the_same_bot_identity_and_history() {
        let store = super::super::identity_fixture::fixture();
        let before = store.personal_identity("u", "alpha").unwrap();
        let after = store
            .update_personal_engine("u", "alpha", "copilot", Some("chosen"))
            .unwrap();
        assert_eq!(after.conversation_id, before.conversation_id);
        assert_eq!(after.scope_id, before.scope_id);
        assert_eq!(after.title, before.title);
        assert_eq!(after.appearance, before.appearance);
        assert_eq!(after.description, before.description);
        assert_eq!(
            (&after.harness_id, after.model_id.as_deref()),
            (&"copilot".to_string(), Some("chosen"))
        );
        let count: i64 = store
            .lock_connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM conversations", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 3);
        let binding = store.conversation_binding("u", "alpha").unwrap().unwrap();
        assert!(binding.native_session_id.is_none());
        assert!(binding.adapter_version.is_none());
        assert_eq!(binding.state, "idle");
    }

    #[test]
    fn foreign_archived_and_project_conversations_cannot_change_engine() {
        let store = super::super::identity_fixture::fixture();
        assert!(store
            .update_personal_engine("other", "alpha", "copilot", None)
            .is_err());
        store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE conversations SET archived_at=2 WHERE id='alpha'",
                [],
            )
            .unwrap();
        assert!(store
            .update_personal_engine("u", "alpha", "copilot", None)
            .is_err());
        store
            .lock_connection()
            .unwrap()
            .execute("UPDATE conversations SET purpose=NULL WHERE id='beta'", [])
            .unwrap();
        assert!(store
            .update_personal_engine("u", "beta", "copilot", None)
            .is_err());
    }
}
