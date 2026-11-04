//! Restart recovery reads only receipts that name this account's own Task, chat and attempt.
use super::personal_lifetime_fixture::{Chat, Fixture, NOW};
use serde_json::{json, Value};

const PAGE: &str = "browser:11111111-1111-4111-8111-111111111111";

fn receipt(chat: &str, thread: &str, task: &str, worker: Option<(&str, &str, i64)>) -> Value {
    json!({"tab": 1, "url": "https://example.test/a", "resourceId": PAGE, "owner": {
        "threadId": thread, "taskId": task, "sourceConversationId": chat,
        "runId": worker.map(|w| w.0), "workerId": worker.map(|w| w.1), "generation": worker.map(|w| w.2)}})
}

fn record(fixture: &Fixture, chat: &str, sequence: i64, label: &str, output: &Value, wrap: bool) {
    let db = fixture.store.lock_connection().unwrap();
    let id = format!("item-{chat}-{sequence}");
    db.execute(
        "INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,created_at,\
         semantic_type,revision,normalized_status,payload_json) \
         VALUES(?1,?2,'user-1',?3,'harness','activity','harness_generated',1,'tool.call',1,'succeeded',?4)",
        rusqlite::params![id, chat, sequence, json!({"label": label}).to_string()],
    )
    .unwrap();
    let body = if wrap {
        json!({"content": [{"type": "text", "text": output.to_string()}]})
    } else {
        output.clone()
    };
    db.execute(
        "INSERT INTO conversation_item_content_blocks(id,user_id,conversation_item_id,block_key,ordinal,\
         content_model_version,semantic_type,revision,storage_kind,inline_json,complete,content_sha256,created_at,updated_at) \
         VALUES(?1,'user-1',?2,'output',1,1,'tool.output',1,'inline_json',?3,1,'x',1,1)",
        rusqlite::params![format!("block-{id}"), id, body.to_string()],
    )
    .unwrap();
}

fn pages(fixture: &Fixture, chat: &Chat) -> Vec<String> {
    fixture
        .service
        .personal_browser_pages("user-1", &chat.thread)
        .unwrap()
        .pages
        .into_iter()
        .map(|page| format!("{} {}", page.resource_id, page.url))
        .collect()
}

#[test]
fn a_root_and_a_worker_receipt_are_recovered_but_only_with_their_own_owner() {
    let fixture = Fixture::new();
    let chat = fixture.chat("Browse");
    let (worker, conversation) = fixture.start(&chat, "reader", "investigator", NOW + 10);

    record(
        &fixture,
        &chat.id,
        1,
        "mcp__exec__browser_open",
        &receipt(&chat.id, &chat.thread, &chat.id, None),
        true,
    );
    assert_eq!(
        pages(&fixture, &chat),
        [format!("{PAGE} https://example.test/a")]
    );

    let owned = receipt(
        &conversation,
        &chat.thread,
        &chat.id,
        Some((&chat.run, &worker, 1)),
    );
    record(&fixture, &conversation, 1, "browser_open", &owned, false);
    assert_eq!(
        pages(&fixture, &chat).len(),
        1,
        "same logical page is not listed twice"
    );
}

#[test]
fn forged_foreign_or_unsafe_receipts_are_ignored() {
    let fixture = Fixture::new();
    let chat = fixture.chat("Browse");
    let (worker, conversation) = fixture.start(&chat, "reader", "investigator", NOW + 10);
    let wrong_generation = receipt(
        &conversation,
        &chat.thread,
        &chat.id,
        Some((&chat.run, &worker, 2)),
    );
    let other_task = receipt(&chat.id, &chat.thread, "someone-elses-task", None);
    let other_chat = receipt("another-chat", &chat.thread, &chat.id, None);
    let mut credential = receipt(&chat.id, &chat.thread, &chat.id, None);
    credential["url"] = json!("https://user:secret@example.test/");
    let mut script = receipt(&chat.id, &chat.thread, &chat.id, None);
    script["url"] = json!("javascript:alert(1)");
    let mut bad_id = receipt(&chat.id, &chat.thread, &chat.id, None);
    bad_id["resourceId"] = json!("browser:not-a-uuid");

    record(
        &fixture,
        &conversation,
        1,
        "browser_open",
        &wrong_generation,
        false,
    );
    for (index, forged) in [other_task, other_chat, credential, script, bad_id]
        .iter()
        .enumerate()
    {
        record(
            &fixture,
            &chat.id,
            index as i64 + 1,
            "browser_open",
            forged,
            false,
        );
    }
    record(
        &fixture,
        &chat.id,
        9,
        "web_browser_open_helper",
        &receipt(&chat.id, &chat.thread, &chat.id, None),
        false,
    );
    assert!(pages(&fixture, &chat).is_empty());
}

#[test]
fn another_account_or_a_deleted_task_gets_nothing() {
    let fixture = Fixture::new();
    let chat = fixture.chat("Browse");
    record(
        &fixture,
        &chat.id,
        1,
        "browser_open",
        &receipt(&chat.id, &chat.thread, &chat.id, None),
        false,
    );

    assert!(fixture
        .service
        .personal_browser_pages("user-2", &chat.thread)
        .is_none());
    assert!(fixture
        .service
        .personal_browser_pages("user-1", "missing")
        .is_none());
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET deleted_at=5 WHERE id=?1",
            [&chat.id],
        )
        .unwrap();
    assert!(fixture
        .service
        .personal_browser_pages("user-1", &chat.thread)
        .is_none());
}
