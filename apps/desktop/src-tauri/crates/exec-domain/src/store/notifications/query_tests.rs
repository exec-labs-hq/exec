//! Inbox reading: order, paging, source filtering, and dismissal.
use super::*;
use crate::store::tests::store_with_conversation;

const NOW: i64 = 1_757_000_000_000;

fn write_at(kind: &str, subject: &str, occurred_at_ms: i64) -> NotificationWrite {
    NotificationWrite {
        kind: kind.into(),
        dedupe_key: format!("{kind}:{subject}"),
        subject_kind: "run".into(),
        subject_id: subject.into(),
        group_key: None,
        project_id: None,
        reason_code: None,
        params: "{}".into(),
        item_count: 1,
        occurred_at_ms,
    }
}

fn page(store: &crate::store::Store, after: Option<InboxCursor>) -> Vec<NotificationRecord> {
    store
        .list_notifications("user-1", "org-1", InboxFilter::All, None, after)
        .unwrap()
}

/// The list reads newest first, whatever kind a row is, because the page groups
/// rows by day. A kind-first order puts a five-day-old alert above today's work
/// and makes the day groups run backwards.
#[test]
fn the_inbox_reads_newest_first_regardless_of_kind() {
    let store = store_with_conversation();
    store
        .reconcile_notifications(
            "user-1",
            "org-1",
            "loops",
            &[write_at("loops.run.blocked", "old-alert", NOW)],
            NOW,
        )
        .unwrap();
    store
        .upsert_notification(
            "user-1",
            "org-1",
            &write_at("loops.run.ready", "new-event", NOW + 5_000),
            NOW,
        )
        .unwrap();
    let subjects: Vec<_> = page(&store, None)
        .into_iter()
        .map(|row| row.subject_id)
        .collect();
    assert_eq!(subjects, ["new-event", "old-alert"]);
}

/// Paging continues from `(occurred_at_ms, id)`, so the order must be exactly
/// that key. Any other order skips or repeats rows at a page boundary.
#[test]
fn paging_visits_every_row_exactly_once() {
    let store = store_with_conversation();
    for index in 0..60_i64 {
        let kind = if index % 2 == 0 {
            "loops.run.ready"
        } else {
            "loops.run.blocked"
        };
        store
            .upsert_notification(
                "user-1",
                "org-1",
                &write_at(kind, &format!("run-{index:02}"), NOW + index),
                NOW,
            )
            .unwrap();
    }
    let first = page(&store, None);
    assert_eq!(first.len(), 50);
    let last = first.last().unwrap();
    let second = page(
        &store,
        Some(InboxCursor {
            occurred_at_ms: last.occurred_at_ms,
            id: last.id.clone(),
        }),
    );
    let mut seen: Vec<_> = first
        .iter()
        .chain(second.iter())
        .map(|row| row.subject_id.clone())
        .collect();
    let expected: Vec<_> = (0..60)
        .rev()
        .map(|index| format!("run-{index:02}"))
        .collect();
    assert_eq!(seen, expected);
    seen.dedup();
    assert_eq!(seen.len(), 60);
}

/// `loops.engine` is part of Loops. The Loops tab and its count must include it.
#[test]
fn a_source_filter_includes_the_sources_beneath_it() {
    let store = store_with_conversation();
    store
        .reconcile_notifications(
            "user-1",
            "org-1",
            "loops.engine",
            &[write_at("loops.engine.unhealthy", "engine", NOW)],
            NOW,
        )
        .unwrap();
    store
        .upsert_notification(
            "user-1",
            "org-1",
            &write_at("loops.run.ready", "run-1", NOW),
            NOW,
        )
        .unwrap();
    let kinds = |source: &str| {
        let mut kinds: Vec<_> = store
            .list_notifications("user-1", "org-1", InboxFilter::Source, Some(source), None)
            .unwrap()
            .into_iter()
            .map(|row| row.kind)
            .collect();
        kinds.sort();
        kinds
    };
    assert_eq!(
        kinds("loops"),
        ["loops.engine.unhealthy", "loops.run.ready"]
    );
    assert_eq!(kinds("loops.engine"), ["loops.engine.unhealthy"]);
    assert!(kinds("loop").is_empty(), "a prefix is not a family");
    assert!(kinds("%").is_empty(), "the filter is not a pattern");
}

/// Dismissing answers the statement that was on screen. When the same problem
/// returns or changes, that is a new statement and it must be visible again.
#[test]
fn a_dismissed_alert_reappears_when_its_condition_returns() {
    let store = store_with_conversation();
    let open = [write_at("loops.run.blocked", "run-1", NOW)];
    let reconcile = |open: &[NotificationWrite], at: i64| {
        store
            .reconcile_notifications("user-1", "org-1", "loops", open, at)
            .unwrap();
    };
    reconcile(&open, NOW);
    let id = page(&store, None)[0].id.clone();
    store
        .dismiss_notification("user-1", "org-1", &id, NOW)
        .unwrap();

    reconcile(&open, NOW + 1_000);
    assert!(
        page(&store, None).is_empty(),
        "an unchanged condition stays dismissed"
    );

    reconcile(&[], NOW + 2_000);
    reconcile(&open, NOW + 3_000);
    let rows = page(&store, None);
    assert_eq!(rows.len(), 1, "the problem came back");
    assert!(rows[0].resolved_at_ms.is_none() && rows[0].read_at_ms.is_none());
}
