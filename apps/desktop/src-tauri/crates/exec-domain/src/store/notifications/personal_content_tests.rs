//! What a personal notice says in the inbox, and what it never says in a banner.
use super::personal_tests::personal;
use crate::orchestration::message::MessageKind;
use crate::store::orchestration::message_fixture::{Swarm, NOW};

fn display_of(s: &Swarm, kind: &str) -> serde_json::Value {
    let params: String = s
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT params FROM notifications WHERE kind=?1",
            [kind],
            |row| row.get(0),
        )
        .unwrap();
    serde_json::from_str::<serde_json::Value>(&params).unwrap()
}

fn pass(s: &Swarm) {
    s.store
        .reconcile_personal_notifications("user-1", NOW + 5)
        .unwrap();
}

fn ask(s: &Swarm, text: &str) {
    s.insert(&s.message(&s.a, &s.root, MessageKind::Question, text, "q1"));
}

fn set(s: &Swarm, sql: &str) {
    s.store
        .lock_connection()
        .unwrap()
        .execute_batch(sql)
        .unwrap();
}

/// A person opens the inbox to learn what is being asked of them. The row says
/// which task and the question itself, cut to a line or two - not a label that
/// every row shares.
#[test]
fn a_question_row_shows_its_task_and_the_question() {
    let s = personal();
    ask(&s, "Should the migration keep   the old\ncolumns?");
    pass(&s);
    let params = display_of(&s, "personal.work.needs_answer");
    let display = &params["display"];
    assert_eq!(display["inboxTitle"], "Swarm");
    assert_eq!(display["label"], "Needs your answer");
    assert_eq!(
        display["inboxBody"],
        "Should the migration keep the old columns?"
    );
    assert!(
        params.get("question").is_none() && params.get("title").is_none(),
        "the text lives in the saved display once, not twice"
    );
}

/// The banner can appear on a locked screen or a shared one. It keeps its fixed
/// words; only the in-app list carries the worker's.
#[test]
fn the_banner_keeps_fixed_copy_while_the_inbox_carries_the_words() {
    let s = personal();
    ask(&s, "Use the staging key for the deploy?");
    pass(&s);
    let display = &display_of(&s, "personal.work.needs_answer")["display"];
    assert_eq!(display["title"], "A task needs your answer");
    assert_eq!(
        display["nativeBody"],
        "Open the chat to read the question and reply."
    );
}

/// Words from a worker are shown, so a credential in them must not be.
#[test]
fn a_secret_in_the_question_is_redacted_and_long_text_is_cut() {
    let s = personal();
    ask(
        &s,
        &format!("Is token=abcdef123456 right? {}", "word ".repeat(200)),
    );
    pass(&s);
    let body = display_of(&s, "personal.work.needs_answer")["display"]["inboxBody"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(!body.contains("abcdef123456"), "{body}");
    assert!(body.chars().count() <= 240 && body.ends_with('…'));
}

/// A question near the stored limit must not break the whole pass: one long
/// question may not hide every other notification.
#[test]
fn a_question_at_the_size_limit_still_reconciles() {
    let s = personal();
    ask(&s, &"x".repeat(4000));
    pass(&s);
    assert_eq!(s.count("SELECT COUNT(*) FROM notifications"), 1);
}

#[test]
fn a_finished_row_shows_the_reported_summary() {
    let s = personal();
    s.insert(&s.message(
        &s.a,
        &s.root,
        MessageKind::Result,
        "Added the retry test and fixed the race.",
        "r1",
    ));
    set(
        &s,
        "UPDATE orchestration_worker_attempts SET state='succeeded',ended_at_ms=1700000000000 WHERE worker_id='worker-a';
         UPDATE orchestration_workers SET state='completed' WHERE id='worker-a';",
    );
    pass(&s);
    let display = &display_of(&s, "personal.work.ready")["display"];
    assert!(
        display.get("label").is_none(),
        "the summary says it; no state word"
    );
    assert_eq!(display["inboxTitle"], "Swarm");
    assert_eq!(
        display["inboxBody"],
        "Added the retry test and fixed the race."
    );
    assert_eq!(display["title"], "Work finished");
}

#[test]
fn a_failed_row_says_why_in_plain_words_and_never_shows_the_code() {
    let s = personal();
    set(
        &s,
        "UPDATE orchestration_worker_attempts SET state='failed',ended_at_ms=1000,failure_code='rate_limited' WHERE worker_id='worker-a';
         UPDATE orchestration_workers SET state='failed' WHERE id='worker-a';",
    );
    pass(&s);
    let display = &display_of(&s, "personal.work.failed")["display"];
    assert_eq!(display["label"], "Failed");
    assert_eq!(
        display["inboxBody"],
        "This agent reached its usage limit for now."
    );
    set(
        &s,
        "UPDATE orchestration_worker_attempts SET failure_code='some_new_code' WHERE worker_id='worker-a';",
    );
    pass(&s);
    let body = display_of(&s, "personal.work.failed")["display"]["inboxBody"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(body, "Something went wrong. Open the chat to try again.");
}

/// A task renamed after the notice was written is shown under its current name.
#[test]
fn a_renamed_task_updates_its_row_without_a_new_row() {
    let s = personal();
    ask(&s, "Proceed?");
    pass(&s);
    set(
        &s,
        "UPDATE conversations SET title='Ship the importer' WHERE id='conversation-1'",
    );
    pass(&s);
    assert_eq!(s.count("SELECT COUNT(*) FROM notifications"), 1);
    assert_eq!(
        display_of(&s, "personal.work.needs_answer")["display"]["inboxTitle"],
        "Ship the importer"
    );
}

/// `threads.title` keeps the placeholder it was created with, and a chat can
/// still be unnamed. Neither may reach a row as "New chat".
#[test]
fn a_placeholder_chat_name_falls_back_to_the_work_then_to_nothing() {
    let s = personal();
    set(
        &s,
        "UPDATE threads SET title='New chat' WHERE id='thread-1';
         UPDATE conversations SET title='New chat' WHERE id='conversation-1';",
    );
    ask(&s, "Proceed?");
    pass(&s);
    let title =
        |s: &Swarm| display_of(s, "personal.work.needs_answer")["display"]["inboxTitle"].clone();
    assert_eq!(title(&s), "Child", "the delegated work's own name");
    set(
        &s,
        "UPDATE orchestration_workers SET title='New chat' WHERE id='worker-a'",
    );
    pass(&s);
    assert!(
        title(&s).is_null(),
        "no placeholder is ever shown as a name"
    );
    set(
        &s,
        "UPDATE conversations SET title='Attached 2 files' WHERE id='conversation-1'",
    );
    pass(&s);
    assert!(title(&s).is_null());
}

/// A result row never says "finished", even when its task has no name yet.
#[test]
fn an_unnamed_tasks_result_row_is_still_titled_without_a_state_word() {
    let s = personal();
    set(
        &s,
        "UPDATE conversations SET title='New chat' WHERE id='conversation-1';
         UPDATE orchestration_workers SET title='New chat' WHERE id='worker-a';",
    );
    s.insert(&s.message(
        &s.a,
        &s.root,
        MessageKind::Result,
        "Added the retry test.",
        "r1",
    ));
    set(
        &s,
        "UPDATE orchestration_worker_attempts SET state='succeeded',ended_at_ms=1700000000000 WHERE worker_id='worker-a';
         UPDATE orchestration_workers SET state='completed' WHERE id='worker-a';",
    );
    pass(&s);
    let display = &display_of(&s, "personal.work.ready")["display"];
    assert_eq!(display["inboxTitle"], "Task update");
    assert!(display.get("label").is_none());
    assert_eq!(display["inboxBody"], "Added the retry test.");
}
