//! Project chat creation is reserved once before native startup begins.

use super::*;
use crate::store::creation_requests::creation_request_hash;

impl Store {
    pub(crate) fn reserve_conversation_creation(
        &self,
        binding: NewConversationBinding<'_>,
        planning: Option<&str>,
    ) -> Result<(ConversationBinding, bool), LedgerError> {
        let hash = creation_request_hash(&binding, None, planning);
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let tx = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let thread_owned: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM threads WHERE id=?1 AND user_id=?2
              AND kind='repository' AND state='active' AND deleted_at IS NULL)",
            params![binding.thread_id, binding.user_id],
            |row| row.get(0),
        )?;
        if !thread_owned {
            return Err(LedgerError::NotOwned);
        }
        let existing: Option<(String, Option<String>)> = tx
            .query_row(
                "SELECT user_id,creation_request_hash FROM conversations WHERE id=?1",
                [binding.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let created = match existing {
            Some((owner, _)) if owner != binding.user_id => return Err(LedgerError::NotOwned),
            Some((_, stored)) if stored.as_deref() != Some(hash.as_str()) => {
                return Err(LedgerError::CreationRequestConflict)
            }
            Some(_) => false,
            None => {
                tx.execute("INSERT INTO conversations(id,thread_id,user_id,title,created_at,updated_at,
                    harness_id,selected_model_id,adapter_version,transcript_protocol,state,title_source,creation_request_hash)
                    VALUES(?1,?2,?3,?4,?5,?5,?6,?7,?8,?9,'creating',?10,?11)",
                    params![binding.id,binding.thread_id,binding.user_id,binding.title,binding.now,
                        binding.harness_id,binding.selected_model_id,binding.adapter_version,
                        binding.transcript_protocol,binding.title_source,hash])?;
                true
            }
        };
        let conversation = conversation_binding_from_connection(&tx, binding.user_id, binding.id)?
            .ok_or(LedgerError::UnknownConversation)?;
        tx.commit()?;
        Ok((conversation, created))
    }
}
