//! Browser pages capture this owner, so it must name exactly the executing Task and attempt.
use super::personal_lifetime_fixture::{Fixture, NOW};

#[test]
fn a_root_chat_owns_its_own_task_and_a_worker_names_its_root_and_attempt() {
    let fixture = Fixture::new();
    let chat = fixture.chat("Owner");
    let (worker, conversation) = fixture.start(&chat, "reader", "investigator", NOW + 10);

    let root = fixture
        .service
        .personal_owner("user-1", &chat.thread, &chat.id, Some(&chat.run))
        .unwrap();
    assert_eq!(
        (root.task_id.as_str(), root.source_conversation_id.as_str()),
        (chat.id.as_str(), chat.id.as_str())
    );
    assert_eq!((root.worker_id, root.generation), (None, None));

    let hidden = fixture
        .service
        .personal_owner("user-1", &chat.thread, &conversation, None)
        .unwrap();
    assert_eq!(hidden.task_id, chat.id);
    assert_eq!(hidden.source_conversation_id, conversation);
    assert_eq!(hidden.run_id.as_deref(), Some(chat.run.as_str()));
    assert_eq!(
        (hidden.worker_id.as_deref(), hidden.generation),
        (Some(worker.as_str()), Some(1))
    );
}

#[test]
fn a_foreign_account_wrong_thread_unknown_chat_or_ended_worker_has_no_owner() {
    let fixture = Fixture::new();
    let chat = fixture.chat("Owner");
    let (worker, conversation) = fixture.start(&chat, "reader", "investigator", NOW + 10);
    let owner =
        |user: &str, thread: &str, id: &str| fixture.service.personal_owner(user, thread, id, None);

    assert!(owner("user-2", &chat.thread, &conversation).is_none());
    assert!(owner("user-1", "other-thread", &conversation).is_none());
    assert!(owner("user-1", &chat.thread, "missing").is_none());

    fixture.finish(&worker, &conversation, "done", NOW + 20);
    assert!(owner("user-1", &chat.thread, &conversation).is_none());
    assert!(owner("user-1", &chat.thread, &chat.id).is_some());
}
