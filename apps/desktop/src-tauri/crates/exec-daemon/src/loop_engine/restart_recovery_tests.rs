//! Restart recovery operates on reopened SQLite state, including beyond one page.
use super::engine::Engine;
use super::test_support::{add_queued_run, world, World, NOW};
use exec_domain::sessions::fake_effects::FakeEffects;
use exec_domain::sessions::service::SessionService;
use exec_domain::store::Store;
use std::sync::Arc;

fn reopened(mut fixture: World, path: &std::path::Path) -> World {
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute("VACUUM INTO ?1", [path.to_str().unwrap()])
        .unwrap();
    let store = Arc::new(Store::open(path).unwrap());
    let effects = Arc::new(FakeEffects::new(store.clone(), NOW));
    let sessions = Arc::new(SessionService::new(store.clone(), effects.clone()));
    fixture.engine = Engine {
        store: store.clone(),
        health_cursor: std::sync::Mutex::default(),
        archive: Arc::new(super::achieved_archive::NoArchive),
        sessions: sessions.clone(),
        effects: effects.clone(),
        events: fixture.events.clone(),
        clock: fixture.clock.clone(),
        home: None,
    };
    fixture.effects = effects;
    fixture.store = store;
    fixture.sessions = sessions;
    fixture
}

fn count(store: &Store, sql: &str) -> i64 {
    store
        .lock_connection()
        .unwrap()
        .query_row(sql, [], |row| row.get(0))
        .unwrap()
}

#[test]
fn restart_recovers_all_401_persisted_live_runs_across_account_owners() {
    let fixture = world();
    // Start the last row through the real SessionService so recovery must also
    // record its stop, rather than merely updating synthetic session columns.
    let (_, tail) = add_queued_run(&fixture.store, 401);
    fixture.engine.pass();
    assert!(fixture.sessions.run_one_start());
    fixture.engine.pass();
    assert_eq!(fixture.run_text(&tail, "phase"), "running");
    let conversation = fixture.run_text(&tail, "parent_conversation_id");
    for number in 1..=400 {
        add_queued_run(&fixture.store, number);
    }
    let (_, queued) = add_queued_run(&fixture.store, 402);
    let (_, settled) = add_queued_run(&fixture.store, 403);
    fixture.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-2','b@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo-2','user-2','Other','local','/other','main',1,1);
         UPDATE loops SET user_id='user-2',repository_id='repo-2' WHERE id IN
           (SELECT loop_id FROM runs WHERE created_at_ms<401 AND created_at_ms%2=0);
         UPDATE runs SET user_id='user-2',repository_id='repo-2' WHERE created_at_ms<401 AND created_at_ms%2=0;
         UPDATE runs SET phase=CASE WHEN created_at_ms%3=0 THEN 'needs_human' ELSE 'running' END
           WHERE created_at_ms<401;
         UPDATE runs SET phase='settled',outcome='succeeded' WHERE id='run-403';"
    ).unwrap();
    let directory = tempfile::tempdir().unwrap();
    let fixture = reopened(fixture, &directory.path().join("restart.sqlite"));
    assert_eq!(
        count(
            &fixture.store,
            "SELECT COUNT(*) FROM runs WHERE phase IN ('running','needs_human')"
        ),
        401
    );

    fixture.engine.recover_after_restart_with("quit").unwrap();

    assert_eq!(
        count(
            &fixture.store,
            "SELECT COUNT(*) FROM runs WHERE phase IN ('running','needs_human')"
        ),
        0,
        "successful startup must leave no live Run unrecovered beyond the first page"
    );
    assert_eq!(count(&fixture.store, "SELECT COUNT(*) FROM runs WHERE phase='settled' AND pause_code='exec_restarted' AND children_closed_at_ms IS NOT NULL"), 401);
    assert_eq!(
        count(
            &fixture.store,
            "SELECT COUNT(*) FROM run_jobs WHERE state='cancelled'"
        ),
        400
    );
    assert_eq!(
        count(
            &fixture.store,
            "SELECT COUNT(*) FROM run_jobs WHERE run_id='run-401' AND state='succeeded'"
        ),
        1,
        "a completed start job keeps its successful state"
    );
    assert_eq!(
        count(
            &fixture.store,
            "SELECT COUNT(*) FROM notifications WHERE user_id='user-1'"
        ),
        201
    );
    assert_eq!(
        count(
            &fixture.store,
            "SELECT COUNT(*) FROM notifications WHERE user_id='user-2'"
        ),
        200
    );
    let stopped: Option<i64> = fixture
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT stop_requested_at_ms FROM agent_start_requests WHERE conversation_id=?1",
            [&conversation],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        stopped,
        Some(NOW),
        "a bound session beyond the first page must be stopped"
    );
    assert!(fixture
        .run_text(&tail, "pause_detail")
        .starts_with("Exec was quit"));
    assert_eq!(fixture.run_text(&queued, "phase"), "queued");
    assert_eq!(
        fixture.run_text(&settled, "phase||'|'||outcome"),
        "settled|succeeded"
    );
    let notifications = count(&fixture.store, "SELECT COUNT(*) FROM notifications");
    fixture.engine.recover_after_restart_with("quit").unwrap();
    assert_eq!(
        count(&fixture.store, "SELECT COUNT(*) FROM notifications"),
        notifications,
        "a second recovery must not duplicate notices or restart anything"
    );
}

#[test]
fn recovery_failure_is_returned_even_when_the_bad_row_is_after_the_first_page() {
    let fixture = world();
    for number in 1..=201 {
        add_queued_run(&fixture.store, number);
    }
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE runs SET phase='running';
         UPDATE runs SET pursuit_id=NULL WHERE id='run-201';",
        )
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let fixture = reopened(fixture, &directory.path().join("restart.sqlite"));
    let result = fixture
        .engine
        .recover_after_restart_with("stopped unexpectedly");
    assert!(
        result.is_err(),
        "an unrecoverable row beyond page one must prevent successful startup"
    );
    assert_eq!(fixture.run_text("run-201", "phase"), "running");
    assert_eq!(
        count(
            &fixture.store,
            "SELECT COUNT(*) FROM runs WHERE pause_code='exec_restarted'"
        ),
        200
    );
}

#[test]
fn an_expired_recovery_deadline_refuses_startup_without_changing_remaining_runs() {
    let fixture = world();
    add_queued_run(&fixture.store, 1);
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET phase='running'", [])
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let fixture = reopened(fixture, &directory.path().join("restart.sqlite"));
    let deadline = std::time::Instant::now() - std::time::Duration::from_secs(1);
    let error = fixture
        .engine
        .recover_restart_until("quit", deadline)
        .unwrap_err();
    assert!(error.contains("before startup"), "{error}");
    assert_eq!(fixture.run_text("run-1", "phase"), "running");
    assert_eq!(
        count(&fixture.store, "SELECT COUNT(*) FROM notifications"),
        0
    );
    fixture.engine.recover_after_restart_with("quit").unwrap();
    assert_eq!(
        fixture.run_text("run-1", "phase||'|'||pause_code"),
        "settled|exec_restarted"
    );
}

#[test]
fn a_bad_row_still_allows_other_rows_in_its_batch_to_be_recovered_before_refusal() {
    let fixture = world();
    for number in 1..=3 {
        add_queued_run(&fixture.store, number);
    }
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE runs SET phase='running'; UPDATE runs SET pursuit_id=NULL WHERE id='run-1';",
        )
        .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let fixture = reopened(fixture, &directory.path().join("restart.sqlite"));
    assert!(fixture.engine.recover_after_restart_with("quit").is_err());
    assert_eq!(fixture.run_text("run-1", "phase"), "running");
    assert_eq!(
        fixture.run_text("run-2", "phase||'|'||pause_code"),
        "settled|exec_restarted"
    );
    assert_eq!(
        fixture.run_text("run-3", "phase||'|'||pause_code"),
        "settled|exec_restarted"
    );
}
