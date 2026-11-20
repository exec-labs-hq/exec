use super::*;
use crate::store::ledger::NewConversationBinding;
use crate::store::{Store, Thread, ThreadKind};

pub(super) fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@example.com',1,1),('other','o@example.com',1,1);"
    ).unwrap();
    for (id, at) in [("alpha", 1), ("beta", 2), ("gamma", 3)] {
        let thread = Thread {
            id: format!("thread-{id}"),
            repository_id: None,
            title: id.into(),
            kind: ThreadKind::Task,
            branch: String::new(),
            worktree_path: format!("/managed/{id}"),
            last_active: at,
            pinned: false,
            created_at: at,
            updated_at: at,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
            loop_info: None,
        };
        store
            .create_personal_task_conversation(
                NewConversationBinding {
                    id,
                    thread_id: &thread.id,
                    user_id: "u",
                    title: id,
                    title_source: "generated",
                    harness_id: "codex",
                    selected_model_id: Some("gpt"),
                    adapter_version: None,
                    transcript_protocol: "v1",
                    now: at,
                },
                &thread,
            )
            .unwrap();
    }
    store
}

pub(super) fn patch(title: Option<&str>, appearance: AppearancePatch) -> PersonalIdentityPatch {
    PersonalIdentityPatch {
        title: title.map(str::to_owned),
        description: None,
        appearance,
    }
}

pub(super) fn metadata(store: &Store, id: &str) -> (i64, i64, String) {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT entity_version,updated_at,title_source FROM conversations WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap()
}
