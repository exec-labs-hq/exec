//! The voice's read-model of recent chats: derived from the ledger, never stored a second time.
//!
//! Each test names the wrong answer it prevents: claiming work is running when the app has restarted,
//! showing another person's chat, or letting a long task grow what the voice has to hold.

use super::*;
use crate::store::tests::store_with_conversation;

pub(super) const NOW: i64 = 10_000;

pub(super) fn chat(store: &Store, id: &str, thread: &str, title: &str, harness: &str) {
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

pub(super) fn item<'a>(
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

pub(super) fn ask(store: &Store, conversation: &str, turn: &str, text: &str, started: i64) {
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

pub(super) fn step(store: &Store, id: &str, conversation: &str, turn: &str, label: &str) {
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

pub(super) fn query<'a>(about: Option<&'a str>) -> DigestQuery<'a> {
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
fn a_running_task_reports_its_request_age_steps_and_the_agents_latest_words() {
    let store = open_chat();
    step(&store, "s1", "chat-1", "turn-1", "bash");
    store
        .append_item(item(
            "m1",
            "chat-1",
            Some("turn-1"),
            ItemKind::AssistantMessage,
            Some("Now exploring the HTML render path."),
            None,
        ))
        .unwrap();
    let page = store.recent_task_digests(query(None)).unwrap();
    let task = &page.tasks[0];
    assert_eq!(task.state, DigestState::Working);
    assert_eq!(task.request, "pull main and write an artifact");
    assert_eq!(task.where_, "exec");
    assert_eq!(task.agent, "claude code");
    assert_eq!(task.steps_done, 1);
    assert_eq!(task.running_for.as_deref(), Some("16 minutes"));
    assert_eq!(
        task.latest_note.as_deref(),
        Some("Now exploring the HTML render path.")
    );
}

#[test]
fn the_last_five_steps_are_kept_oldest_first_and_older_ones_are_only_counted() {
    let store = open_chat();
    for (i, label) in ["a", "b", "c", "d", "e", "f", "g"].iter().enumerate() {
        step(&store, &format!("s{i}"), "chat-1", "turn-1", label);
    }
    let task = &store.recent_task_digests(query(None)).unwrap().tasks[0];
    assert_eq!(task.steps_done, 7);
    assert_eq!(task.recent_steps, ["c", "d", "e", "f", "g"]);
}

#[test]
fn a_chat_with_a_second_request_also_keeps_the_first_one() {
    let store = open_chat();
    store
        .complete_turn("turn-1", TurnTerminalState::Completed, 9_500)
        .unwrap();
    ask(&store, "chat-1", "turn-2", "also add a diagram", 9_600);
    let task = &store.recent_task_digests(query(None)).unwrap().tasks[0];
    assert_eq!(task.request, "also add a diagram");
    assert_eq!(
        task.first_request.as_deref(),
        Some("pull main and write an artifact")
    );
}

#[test]
fn finished_tasks_say_how_they_ended_and_how_long_ago() {
    let store = open_chat();
    store
        .complete_turn("turn-1", TurnTerminalState::Completed, 9_700)
        .unwrap();
    let done = &store.recent_task_digests(query(None)).unwrap().tasks[0];
    assert_eq!(done.state, DigestState::Done);
    assert_eq!(done.finished_ago.as_deref(), Some("5 minutes"));
    assert_eq!(done.running_for, None);

    for (terminal, expected) in [
        (TurnTerminalState::Failed, DigestState::Failed),
        (TurnTerminalState::Interrupted, DigestState::Stopped),
        (TurnTerminalState::Cancelled, DigestState::Stopped),
    ] {
        let store = open_chat();
        store.complete_turn("turn-1", terminal, 9_700).unwrap();
        assert_eq!(
            store.recent_task_digests(query(None)).unwrap().tasks[0].state,
            expected
        );
    }
}

#[test]
fn waiting_on_the_person_is_reported_only_while_it_is_the_latest_thing() {
    let store = open_chat();
    step(&store, "s1", "chat-1", "turn-1", "bash");
    store
        .append_item(item(
            "q1",
            "chat-1",
            Some("turn-1"),
            ItemKind::ApprovalRequest,
            None,
            Some(r#"{"label":"Run rm"}"#),
        ))
        .unwrap();
    assert_eq!(
        store.recent_task_digests(query(None)).unwrap().tasks[0].state,
        DigestState::NeedsApproval
    );
    step(&store, "s2", "chat-1", "turn-1", "bash");
    assert_eq!(
        store.recent_task_digests(query(None)).unwrap().tasks[0].state,
        DigestState::Working
    );
}

// The wrong answer that matters most: after a restart nothing is running the old turn, so "working" would
// be a lie. With no turn running for the chat it is reported as unknown, and the person is sent to the chat.
#[test]
fn a_turn_the_agent_is_not_running_is_unknown_never_working() {
    let store = open_chat();
    let mut restarted = query(None);
    restarted.running_conversations = &[];
    let task = &store.recent_task_digests(restarted).unwrap().tasks[0];
    assert_eq!(task.state, DigestState::Unknown);
    assert_eq!(task.running_for, None);
}
