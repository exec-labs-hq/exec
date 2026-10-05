//! A paused Run keeps one inbox row across the reconcile, however many there are.

use rusqlite::params;

use super::pause_fixtures::{facts, fixture, pause, text, NOW};
use crate::loops::failure::PauseCode;
#[test]
fn events_keep_only_the_most_recent_two_hundred() {
    let store = fixture(Some("enabled"), None);
    let connection = store.lock_connection().unwrap();
    for index in 0..250 {
        super::events::append_event(
            &connection,
            "run-1",
            "note",
            None,
            &format!("n{index}"),
            NOW,
        )
        .unwrap();
    }
    assert_eq!(
        text(&connection, "SELECT COUNT(*) FROM loop_run_events"),
        "200"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT text FROM loop_run_events ORDER BY seq LIMIT 1"
        ),
        "n50"
    );
}

#[test]
fn the_reconcile_keeps_the_very_row_the_pause_wrote() {
    let store = fixture(Some("enabled"), None);
    pause(&store, PauseCode::ProviderAuth, "401 key refused", NOW);
    let before = {
        let connection = store.lock_connection().unwrap();
        text(
            &connection,
            "SELECT id||'|'||params||'|'||version FROM notifications",
        )
    };
    assert_eq!(
        store.run_organizations("user-1").unwrap(),
        [""],
        "the local partition is reconciled"
    );
    let open = store.open_run_conditions("user-1").unwrap();
    assert_eq!(open.len(), 1);
    let write = super::paused_condition_notification(&open[0]).expect("paused rows rebuild");
    store
        .reconcile_notifications("user-1", "", "loops", &[write], NOW + 60_000)
        .unwrap();
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(
            &connection,
            "SELECT id||'|'||params||'|'||version FROM notifications"
        ),
        before,
        "an unchanged re-observation changes nothing"
    );
    assert_eq!(
        text(
            &connection,
            "SELECT COALESCE(resolved_at_ms,'open') FROM notifications"
        ),
        "open"
    );
}

#[test]
fn an_acknowledged_pause_closes_its_alert_and_keeps_it_readable() {
    let store = fixture(Some("enabled"), None);
    pause(&store, PauseCode::ProviderAuth, "401", NOW);
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET acknowledged_at_ms=?1", [NOW + 1])
        .unwrap();
    assert!(store.open_run_conditions("user-1").unwrap().is_empty());
    store
        .reconcile_notifications("user-1", "", "loops", &[], NOW + 2)
        .unwrap();
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(&connection, "SELECT resolved_at_ms FROM notifications"),
        (NOW + 2).to_string()
    );
    assert_eq!(text(&connection, "SELECT COUNT(*) FROM notifications"), "1");
}

#[test]
fn more_than_one_page_of_paused_runs_is_read_in_full() {
    let store = fixture(Some("enabled"), None);
    {
        let connection = store.lock_connection().unwrap();
        let mut statement = connection
            .prepare(
                "INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                                  thread_id,phase,outcome,brief_snapshot,max_run_seconds,report_timestamp_ms,
                                  created_at_ms,updated_at_ms,pursuit_id,pause_code,pause_summary,ended_at_ms)
                 VALUES(?1,'loop-1',1,'user-1','','repo-1',?2,'schedule','thread-1','settled','failed','b',60,1,1,1,
                        ?1,'agent_crashed','crashed',1)",
            )
            .unwrap();
        for index in 2..=450_i64 {
            statement
                .execute(params![format!("run-{index:04}"), index])
                .unwrap();
        }
    }
    let open = store.open_run_conditions("user-1").unwrap();
    assert_eq!(open.len(), 449, "the page boundary loses nothing");
    let mut ids: Vec<_> = open
        .iter()
        .map(|condition| condition.run_id.clone())
        .collect();
    ids.dedup();
    assert_eq!(ids.len(), 449, "and repeats nothing");
}
