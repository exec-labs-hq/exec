use super::*;
use crate::store::tests::store_with_conversation;

const NOW: i64 = 1_757_000_000_000;

fn write(kind: &str, subject: &str) -> NotificationWrite {
    NotificationWrite {
        kind: kind.into(),
        dedupe_key: format!("{kind}:{subject}"),
        subject_kind: "run".into(),
        subject_id: subject.into(),
        group_key: Some("goal:goal-1".into()),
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
    let summary = store.notification_summary("user-1", "org-1").unwrap();
    assert_eq!(summary.open_by_source.get("loops"), Some(&1));

    // A kind that belongs to another source cannot be written through this
    // source, or the next reconcile of that source would delete it.
    assert!(store
        .reconcile_notifications(
            "user-1",
            "org-1",
            "another-source",
            &[write("loops.run.blocked", "run-9")],
            NOW,
        )
        .is_err());
    // And nothing undescribed can be stored at all.
    assert!(store
        .upsert_notification("user-1", "org-1", &write("made.up.kind", "x"), NOW)
        .is_err());
}

/// A person's own Loop notices are in the local partition, and every
/// workspace they switch to still shows them. Another workspace's rows never leak.
#[test]
fn local_loop_notices_are_visible_in_every_workspace_and_other_workspaces_are_not() {
    let store = store_with_conversation();
    store
        .upsert_notification("user-1", "", &write("loops.run.blocked", "run-local"), NOW)
        .unwrap();
    store
        .upsert_notification("user-1", "org-1", &write("loops.run.ready", "run-org"), NOW)
        .unwrap();
    store
        .upsert_notification(
            "user-1",
            "org-2",
            &write("loops.run.ready", "run-other"),
            NOW,
        )
        .unwrap();
    let subjects = |org: &str| {
        let mut rows: Vec<String> = store
            .list_notifications("user-1", org, InboxFilter::All, None, None)
            .unwrap()
            .into_iter()
            .map(|row| row.subject_id)
            .collect();
        rows.sort();
        rows
    };
    assert_eq!(subjects("org-1"), ["run-local", "run-org"]);
    assert_eq!(
        subjects(""),
        ["run-local"],
        "with no workspace chosen only the local partition"
    );
    assert_eq!(
        store
            .notification_summary("user-1", "org-1")
            .unwrap()
            .unread,
        2
    );
    let local_id = store
        .list_notifications("user-1", "", InboxFilter::All, None, None)
        .unwrap()[0]
        .id
        .clone();
    store
        .mark_notifications_read("user-1", "org-1", std::slice::from_ref(&local_id), NOW)
        .unwrap();
    store
        .dismiss_notification("user-1", "org-1", &local_id, NOW)
        .unwrap();
    assert_eq!(
        subjects("org-1"),
        ["run-org"],
        "a local notice can be dismissed from any workspace"
    );
    assert_eq!(subjects("org-2"), ["run-other"]);
}
