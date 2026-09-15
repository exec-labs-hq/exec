use super::*;

pub fn insert_user_attachments_in_transaction(
    transaction: &Transaction<'_>,
    item: &AppendItem<'_>,
    attachments: &[NewUserAttachment<'_>],
) -> Result<(), LedgerError> {
    for attachment in attachments {
        if attachment.id.is_empty()
            || attachment.link_id.is_empty()
            || attachment.sha256.len() != 64
            || !attachment
                .sha256
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
            || attachment.media_type.is_empty()
            || attachment.storage_path.is_empty()
        {
            return Err(LedgerError::InvalidEvent(
                "user attachment metadata is invalid".into(),
            ));
        }
        let byte_count =
            i64::try_from(attachment.byte_count).map_err(|_| LedgerError::TooLarge {
                field: "attachment.byte_count",
                bytes: usize::MAX,
            })?;
        transaction.execute(
            "INSERT INTO artifact_objects( \
               id,user_id,conversation_id,sha256,byte_count,media_type,classification,storage_path,created_at \
             ) VALUES(?1,?2,?3,?4,?5,?6,'other',?7,?8)",
            params![
                attachment.id,
                item.user_id,
                item.conversation_id,
                attachment.sha256,
                byte_count,
                attachment.media_type,
                attachment.storage_path,
                item.now,
            ],
        )?;
        transaction.execute(
            "INSERT INTO conversation_item_artifacts( \
               id,conversation_item_id,artifact_id,relation,created_at \
             ) VALUES(?1,?2,?3,'attachment',?4)",
            params![attachment.link_id, item.id, attachment.id, item.now],
        )?;
    }
    Ok(())
}

pub fn content_block_id(conversation_id: &str, canonical_key: &str, block_key: &str) -> String {
    format!(
        "block:{}",
        content_hash(&format!("{conversation_id}:{canonical_key}:{block_key}"))
    )
}
