//! The voice digest across several chats: which are shown, in what order, and how much of each is kept.

use super::*;
use crate::store::tests::store_with_conversation;

const NOW: i64 = 10_000;

fn chat(store: &Store, id: &str, thread: &str, title: &str, harness: &str) {
    store
        .create_conversation_binding(NewConversationBinding {
            id,
            thread_id: thread,
            user_id: "user-1",
            title,
            title_source: "generated",
            harness_id: harness,
            selected_model_id: None,
            adapter_version: None,
            transcript_protocol: "v2",
            now: 100,
        })
        .unwrap();
}

fn item<'a>(
    id: &'a str,
    conversation: &'a str,
    turn: Option<&'a str>,
    kind: ItemKind,
    text: Option<&'a str>,
    payload: Option<&'a str>,
) -> AppendItem<'a> {
    AppendItem {
        id,
        conversation_id: conversation,
        user_id: "user-1",
        source: if kind == ItemKind::UserMessage {
            ItemSource::User
        } else {
            ItemSource::Harness
        },
        kind,
        native_event_id: None,
        turn_id: turn,
        parent_item_id: None,
        content_origin: if kind == ItemKind::UserMessage {
            ContentOrigin::HumanProvided
        } else {
            ContentOrigin::HarnessGenerated
        },
        rights_basis: "test",
        text_content: text,
        payload_json: payload,
        now: 150,
    }
}

fn ask(store: &Store, conversation: &str, turn: &str, text: &str, started: i64) {
    let user_item = format!("u-{turn}");
    store
        .begin_user_turn(BeginUserTurn {
            item: item(
                &user_item,
                conversation,
                None,
                ItemKind::UserMessage,
                Some(text),
                None,
            ),
            turn: NewTurn {
                id: turn,
                conversation_id: conversation,
                user_item_id: &user_item,
                native_turn_id: None,
                harness_id: "claude_code",
                model_id: None,
                adapter_version: None,
                now: started,
            },
        })
        .unwrap();
}

fn step(store: &Store, id: &str, conversation: &str, turn: &str, label: &str) {
    let payload = format!(r#"{{"label":"{label}","status":"succeeded"}}"#);
    store
        .append_item(item(
            id,
            conversation,
            Some(turn),
            ItemKind::Activity,
            None,
            Some(&payload),
        ))
        .unwrap();
}

fn running() -> &'static [String] {
    static LIVE: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    LIVE.get_or_init(|| ["chat-1", "chat-2"].map(String::from).to_vec())
}

fn query<'a>(about: Option<&'a str>) -> DigestQuery<'a> {
    DigestQuery {
        user_id: "user-1",
        about,
        limit: 6,
        now: NOW,
        running_conversations: running(),
    }
}

fn open_chat() -> Store {
    let store = store_with_conversation();
    chat(
        &store,
        "chat-1",
        "thread-1",
        "Render preview",
        "claude_code",
    );
    ask(
        &store,
        "chat-1",
        "turn-1",
        "pull main and write an artifact",
        9_000,
    );
    store
}

#[test]
fn a_task_chat_is_called_tasks_and_a_project_chat_by_its_project() {
    let store = open_chat();
    store
        .connection
        .lock()
        .unwrap()
        .execute_batch(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind) \
             VALUES('task-thread',NULL,'user-1','Task',1,1,1,'','/tmp/task','task');",
        )
        .unwrap();
    chat(&store, "chat-2", "task-thread", "Plan trip", "codex");
    ask(&store, "chat-2", "turn-9", "find flights", 9_900);
    let wheres: Vec<_> = store
        .recent_task_digests(query(None))
        .unwrap()
        .tasks
        .into_iter()
        .map(|t| t.where_)
        .collect();
    assert_eq!(wheres.len(), 2);
    assert!(wheres.contains(&"Tasks".to_string()) && wheres.contains(&"exec".to_string()));
}

#[test]
fn working_chats_come_first_then_the_most_recent() {
    let store = open_chat();
    store
        .complete_turn("turn-1", TurnTerminalState::Completed, 9_100)
        .unwrap();
    chat(&store, "chat-2", "thread-1", "Second", "codex");
    ask(&store, "chat-2", "turn-2", "second job", 9_200);
    let order: Vec<_> = store
        .recent_task_digests(query(None))
        .unwrap()
        .tasks
        .into_iter()
        .map(|t| t.request)
        .collect();
    assert_eq!(order, ["second job", "pull main and write an artifact"]);
}

#[test]
fn asking_about_one_task_finds_it_by_project_title_or_request_and_says_when_nothing_matches() {
    let store = open_chat();
    chat(&store, "chat-2", "thread-1", "Billing bug", "codex");
    ask(
        &store,
        "chat-2",
        "turn-2",
        "fix the invoice rounding",
        9_200,
    );
    // A chat is titled from its first message, so the titles are set after, as a person may rename them.
    store.connection.lock().unwrap().execute_batch(
        "UPDATE conversations SET title='Billing bug' WHERE id='chat-2'; UPDATE conversations SET title='Render preview' WHERE id='chat-1';",
    ).unwrap();
    for about in ["INVOICE", "billing", "artifact", "render preview"] {
        let page = store.recent_task_digests(query(Some(about))).unwrap();
        assert!(page.about_matched, "{about}");
        assert_eq!(page.tasks.len(), 1, "{about}");
    }
    let none = store
        .recent_task_digests(query(Some("kubernetes")))
        .unwrap();
    assert!(!none.about_matched);
    assert_eq!(
        none.tasks.len(),
        2,
        "nothing matched, so everything is offered instead of nothing"
    );
}

#[test]
fn only_the_signed_in_persons_live_chats_are_visible() {
    let store = open_chat();
    let mut other = query(None);
    other.user_id = "user-2";
    assert!(store.recent_task_digests(other).unwrap().tasks.is_empty());
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE conversations SET deleted_at=5 WHERE id='chat-1'",
            [],
        )
        .unwrap();
    assert!(store
        .recent_task_digests(query(None))
        .unwrap()
        .tasks
        .is_empty());
}

#[test]
fn what_the_voice_holds_is_bounded_however_long_the_task_or_its_words() {
    let store = store_with_conversation();
    // A project's name is typed by the person and was the one field not clipped.
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE repositories SET name = ?1", [&"P".repeat(500)])
        .unwrap();
    chat(&store, "chat-1", "thread-1", "Long", "claude_code");
    ask(
        &store,
        "chat-1",
        "turn-1",
        &format!("{}\u{7}x", "word ".repeat(200)),
        9_000,
    );
    for i in 0..300 {
        step(
            &store,
            &format!("s{i}"),
            "chat-1",
            "turn-1",
            &"L".repeat(200),
        );
    }
    store
        .append_item(item(
            "m1",
            "chat-1",
            Some("turn-1"),
            ItemKind::AssistantMessage,
            Some(&"n".repeat(5_000)),
            None,
        ))
        .unwrap();
    let task = &store.recent_task_digests(query(None)).unwrap().tasks[0];
    assert_eq!(task.steps_done, 300);
    assert!(task.where_.chars().count() <= 160);
    assert!(task.request.chars().count() <= 160 && !task.request.contains('\u{7}'));
    assert_eq!(task.recent_steps.len(), 5);
    assert!(task.recent_steps.iter().all(|s| s.chars().count() <= 60));
    assert!(task.latest_note.as_deref().unwrap().chars().count() <= 240);
    for i in 0..20 {
        let id = format!("extra-{i}");
        chat(&store, &id, "thread-1", "More", "codex");
        ask(&store, &id, &format!("t-{i}"), "more", 9_100);
    }
    assert!(store.recent_task_digests(query(None)).unwrap().tasks.len() <= 6);
}
