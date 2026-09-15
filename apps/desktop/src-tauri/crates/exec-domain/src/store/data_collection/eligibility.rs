use rusqlite::{params, OptionalExtension, Transaction};
use sha2::{Digest, Sha256};

use super::super::ledger::{AppendItem, ItemKind, ItemSource};
use super::CollectionEnvelope;

const OUTBOX_ENTITY_KIND: &str = "conversation_item";

pub fn queue_item_if_eligible(
    transaction: &Transaction<'_>,
    item: &AppendItem<'_>,
    thread_id: &str,
    sequence: i64,
    content_sha256: Option<&str>,
) -> Result<(), rusqlite::Error> {
    let Some(text) = eligible_text(item) else {
        return Ok(());
    };
    let policy: Option<(String, String, String)> = transaction
        .query_row(
            "SELECT snapshot.id,snapshot.policy_version,installation.id \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id=conversation.thread_id \
             JOIN repository_data_policies AS policy ON policy.repository_id=thread.repository_id \
             JOIN collection_policy_snapshots AS snapshot ON snapshot.policy_id=policy.id \
             JOIN collection_installations AS installation \
             WHERE conversation.id=?1 AND conversation.user_id=?2 \
               AND policy.disabled_at IS NULL \
             ORDER BY policy.effective_at DESC LIMIT 1",
            params![item.conversation_id, item.user_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((policy_snapshot_id, policy_version, installation_id)) = policy else {
        return Ok(());
    };
    let repository_id: String = transaction.query_row(
        "SELECT repository_id FROM threads WHERE id=?1",
        [thread_id],
        |row| row.get(0),
    )?;
    let envelope = CollectionEnvelope {
        schema_version: 1,
        installation_id: installation_id.clone(),
        repository_id: repository_id.clone(),
        thread_id: thread_id.into(),
        conversation_id: item.conversation_id.into(),
        item_id: item.id.into(),
        sequence,
        source: item.source.as_str().into(),
        kind: item.kind.as_str().into(),
        content_origin: item.content_origin.as_str().into(),
        rights_basis: item.rights_basis.into(),
        text_content: text.into(),
        content_sha256: content_sha256.unwrap_or_default().into(),
        policy_snapshot_id: policy_snapshot_id.clone(),
        policy_version,
    };
    let payload_json = serde_json::to_string(&envelope).expect("collection envelope serializes");
    let payload_sha256 = hash_text(&payload_json);
    transaction.execute(
        "INSERT INTO cloud_collection_outbox( \
           id,installation_id,user_id,repository_id,policy_snapshot_id,entity_kind,entity_id,entity_version, \
           payload_json,payload_sha256,created_at,next_attempt_at \
         ) VALUES(?1,?2,?3,?4,?5,?6,?7,1,?8,?9,?10,?10) \
         ON CONFLICT(policy_snapshot_id,entity_kind,entity_id,entity_version) DO NOTHING",
        params![uuid::Uuid::new_v4().to_string(), installation_id, item.user_id, repository_id,
          policy_snapshot_id, OUTBOX_ENTITY_KIND, item.id, payload_json, payload_sha256, item.now],
    )?;
    Ok(())
}

fn eligible_text<'a>(item: &'a AppendItem<'a>) -> Option<&'a str> {
    if !matches!(item.source, ItemSource::User | ItemSource::Harness)
        || !matches!(
            item.kind,
            ItemKind::UserMessage | ItemKind::AssistantMessage
        )
        || !matches!(
            item.content_origin.as_str(),
            "human_provided" | "harness_generated"
        )
    {
        return None;
    }
    let text = item.text_content?;
    (!looks_like_secret(text)).then_some(text)
}

fn looks_like_secret(text: &str) -> bool {
    const PREFIXES: [&str; 6] = ["-----BEGIN ", "AKIA", "ghp_", "github_pat_", "sk-", "xoxb-"];
    PREFIXES.iter().any(|prefix| text.contains(prefix))
}

pub fn hash_text(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}
