//! Shared setup for personal chat memory intake tests.

use super::*;
use crate::harness_host::protocol::{
    HarnessContentBlockV1, ItemUpsertEventNormalizedStatus as Status,
};
use crate::store::tests::store_with_conversation;

pub(super) fn fixture() -> Store {
    let store = store_with_conversation();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO threads(id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
               VALUES('personal-thread','user-1','Personal',1,1,1,'','/tmp/personal','task');",
        )
        .unwrap();
    for (id, thread) in [
        ("personal", "personal-thread"),
        ("worker", "personal-thread"),
        ("project-chat", "thread-1"),
    ] {
        store
            .create_conversation_binding(NewConversationBinding {
                id,
                thread_id: thread,
                user_id: "user-1",
                title: "Chat",
                title_source: "generated",
                harness_id: "codex",
                selected_model_id: None,
                adapter_version: None,
                transcript_protocol: "v2",
                now: 100,
            })
            .unwrap();
    }
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET purpose='personal' WHERE id='personal'",
            [],
        )
        .unwrap();
    store
}

pub(super) fn turn(
    store: &Store,
    conversation: &str,
    id: &str,
    origin: ContentOrigin,
    text: &str,
) -> Result<i64, LedgerError> {
    store.begin_user_turn(BeginUserTurn {
        item: AppendItem {
            id,
            conversation_id: conversation,
            user_id: "user-1",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: None,
            turn_id: None,
            parent_item_id: None,
            content_origin: origin,
            rights_basis: "user_authored",
            text_content: Some(text),
            payload_json: None,
            now: 200,
        },
        turn: NewTurn {
            id,
            conversation_id: conversation,
            user_item_id: id,
            native_turn_id: None,
            harness_id: "codex",
            model_id: None,
            adapter_version: None,
            now: 200,
        },
    })
}

pub(super) fn block(key: &str, semantic: &str, ordinal: i64, text: &str) -> HarnessContentBlockV1 {
    HarnessContentBlockV1 {
        block_key: key.into(),
        complete: true,
        content_model_version: 1,
        label: None,
        media_type: Some("text/plain".into()),
        metadata: None,
        ordinal,
        relation: None,
        revision: 1,
        semantic_type: semantic.into(),
        storage: HarnessContentBlockStorageV1::InlineText { text: text.into() },
    }
}

pub(super) fn upsert(
    store: &Store,
    conversation: &str,
    turn_id: &str,
    key: &str,
    semantic: &str,
    status: Status,
    blocks: Vec<HarnessContentBlockV1>,
) {
    let envelope = HarnessEventEnvelope {
        at: 300,
        binding_generation: Some(1),
        event: HarnessEvent::ItemUpsertEvent(ItemUpsertEvent {
            blocks,
            canonical_key: format!("turn/{turn_id}/item/{key}"),
            kind: "item_upsert".into(),
            native_item_id: Some(key.into()),
            native_status: None,
            normalized_status: status,
            parent_canonical_key: None,
            recovered: None,
            revision: if matches!(status, Status::Working) {
                1
            } else {
                2
            },
            semantic_type: semantic.into(),
            title: None,
        }),
        event_id: format!("upsert:{key}:{}", store_nonce()),
        exec_turn_id: Some(turn_id.into()),
        runtime: None,
        sequence: 2,
        session_id: Some(conversation.into()),
    };
    store
        .append_harness_event(conversation, &envelope, 300)
        .unwrap();
}

fn store_nonce() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

pub(super) fn rows(store: &Store) -> Vec<(String, String, Option<String>, serde_json::Value)> {
    let connection = store.lock_connection().unwrap();
    let mut statement = connection
        .prepare(
            "SELECT id,native_session_id,project_id,payload_json FROM memory_ingest_outbox ORDER BY id",
        )
        .unwrap();
    statement
        .query_map([], |row| {
            let payload: String = row.get(3)?;
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                serde_json::from_str(&payload).unwrap(),
            ))
        })
        .unwrap()
        .map(Result::unwrap)
        .collect()
}
