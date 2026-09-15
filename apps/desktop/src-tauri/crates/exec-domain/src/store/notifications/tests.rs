use super::*;
use crate::store::tests::store_with_conversation;

const NOW: i64 = 1_757_000_000_000;

fn write(kind: &str, subject: &str) -> NotificationWrite {
    NotificationWrite {
        kind: kind.into(),
        dedupe_key: format!("{kind}:{subject}"),
        subject_kind: "loop_run".into(),
        subject_id: subject.into(),
        group_key: Some("loop:loop-1".into()),
        project_id: Some("repository-1".into()),
        reason_code: Some("workspace_has_unsaved_work".into()),
        params: "{\"label\":\"Nightly deps\"}".into(),
        item_count: 1,
        occurred_at_ms: NOW,
    }
}

/// The distinction the whole design rests on. An alert is a condition, so
/// re-observing it must not grow a list and its ending must clear it
/// without anybody clicking. An event happened, so nothing that comes later
/// may take it away.
#[test]
fn an_alert_ends_by_itself_and_an_event_never_does() {
    let store = store_with_conversation();
    let open = vec![write("loops.run.blocked", "run-1")];

    for _ in 0..3 {
        store
            .reconcile_notifications("user-1", "org-1", "loops", &open, NOW)
            .unwrap();
    }
    store
        .upsert_notification("user-1", "org-1", &write("loops.run.ready", "run-2"), NOW)
        .unwrap();
    let rows = store
        .list_notifications("user-1", "org-1", InboxFilter::All, None, None)
        .unwrap();
    assert_eq!(
        rows.len(),
        2,
        "observing a condition three times is one row"
    );
    assert_eq!(
        store
            .notification_summary("user-1", "org-1")
            .unwrap()
            .unread,
        2,
    );

    // The condition ends. Nobody dismissed anything.
    store
        .reconcile_notifications("user-1", "org-1", "loops", &[], NOW + 1_000)
        .unwrap();
    let rows = store
        .list_notifications("user-1", "org-1", InboxFilter::All, None, None)
        .unwrap();
    let alert = rows
        .iter()
        .find(|row| row.kind == "loops.run.blocked")
        .unwrap();
    assert!(alert.resolved_at_ms.is_some(), "the alert closed itself");
    let event = rows
        .iter()
        .find(|row| row.kind == "loops.run.ready")
        .unwrap();
    assert!(event.resolved_at_ms.is_none(), "the event still happened");
    let summary = store.notification_summary("user-1", "org-1").unwrap();
    assert_eq!(summary.unread, 1, "a problem that ended stops asking");
    assert_eq!(summary.open_by_source.get("loops"), None);
}

/// Reconciling one source must not touch another's rows, and a workspace is
/// a boundary even for the same account.
#[test]
fn reconciling_one_source_leaves_every_other_row_alone() {
    let store = store_with_conversation();
    store
        .reconcile_notifications(
            "user-1",
            "org-1",
            "loops",
            &[write("loops.run.blocked", "run-1")],
            NOW,
        )
        .unwrap();
    let mut plan = write("plans.blocked", "plan-1");
    plan.subject_kind = "plan".into();
    plan.group_key = Some("plan:plan-1".into());
    store
        .reconcile_notifications("user-1", "org-1", "plans", &[plan], NOW)
        .unwrap();

    store
        .reconcile_notifications("user-1", "org-1", "plans", &[], NOW + 1)
        .unwrap();
    let summary = store.notification_summary("user-1", "org-1").unwrap();
    assert_eq!(summary.open_by_source.get("loops"), Some(&1));
    assert_eq!(summary.open_by_source.get("plans"), None);

    // A kind that belongs to another source cannot be written through this
    // source, or the next reconcile of that source would delete it.
    assert!(store
        .reconcile_notifications(
            "user-1",
            "org-1",
            "plans",
            &[write("loops.run.blocked", "run-9")],
            NOW,
        )
        .is_err());
    // And nothing undescribed can be stored at all.
    assert!(store
        .upsert_notification("user-1", "org-1", &write("made.up.kind", "x"), NOW)
        .is_err());
}
