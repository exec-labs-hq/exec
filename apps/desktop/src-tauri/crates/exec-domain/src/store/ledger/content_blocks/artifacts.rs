use rusqlite::params;

use super::super::{content_hash, LedgerError};
use super::types::ContentBlockMutation;

pub fn replace_artifact_link(
    transaction: &rusqlite::Transaction<'_>,
    mutation: &ContentBlockMutation<'_>,
) -> Result<(), LedgerError> {
    synchronize_artifact_links(transaction, mutation.conversation_item_id, mutation.now)
}

pub fn synchronize_artifact_links(
    transaction: &rusqlite::Transaction<'_>,
    conversation_item_id: &str,
    now: i64,
) -> Result<(), LedgerError> {
    transaction.execute(
        "DELETE FROM conversation_item_artifacts \
         WHERE conversation_item_id=?1 \
           AND (id LIKE 'content-block:%' OR id LIKE 'content-object:%') \
           AND NOT EXISTS( \
             SELECT 1 FROM conversation_item_content_blocks AS block \
             WHERE block.conversation_item_id=?1 \
               AND block.artifact_id=conversation_item_artifacts.artifact_id \
           )",
        [conversation_item_id],
    )?;
    let mut statement = transaction.prepare(
        "SELECT DISTINCT artifact_id FROM conversation_item_content_blocks \
         WHERE conversation_item_id=?1 AND artifact_id IS NOT NULL",
    )?;
    let artifact_ids = statement
        .query_map([conversation_item_id], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(statement);
    for artifact_id in artifact_ids {
        let link_id = format!(
            "content-object:{}",
            content_hash(&format!("{conversation_item_id}:{artifact_id}"))
        );
        transaction.execute(
            "INSERT OR IGNORE INTO conversation_item_artifacts( \
               id,conversation_item_id,artifact_id,relation,created_at \
             ) VALUES(?1,?2,?3,'other',?4)",
            params![link_id, conversation_item_id, artifact_id, now],
        )?;
    }
    Ok(())
}
