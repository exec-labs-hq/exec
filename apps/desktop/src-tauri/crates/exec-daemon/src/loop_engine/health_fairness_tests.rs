//! Current account selection and fair health paging precede every effect.
use super::test_support::{add_queued_run, world, World, NOW};

fn row(world: &World, number: usize, stalled: bool) -> String {
    let (_, run) = add_queued_run(&world.store, number);
    let thread = format!("health-thread-{number}");
    let conversation = format!("health-conversation-{number}");
    let activity = NOW / 1000 - if stalled { 1801 } else { 0 };
    let connection = world.store.lock_connection().unwrap();
    connection.execute("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,state) VALUES(?1,'repo-1','user-1','t',1,1,1,'branch','/existing','active')", [&thread]).unwrap();
    connection.execute("INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at,state) VALUES(?1,?2,'user-1','c','codex',1,?3,'working')",(&conversation,&thread,activity)).unwrap();
    connection.execute("UPDATE runs SET phase='running',thread_id=?1,parent_conversation_id=?2,updated_at_ms=?3 WHERE id=?4",(&thread,&conversation,number as i64,&run)).unwrap();
    if stalled {
        let item = format!("health-item-{number}");
        let turn = format!("health-turn-{number}");
        connection.execute("INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,created_at) VALUES(?1,?2,'user-1',1,'user','user_message','human_provided',?3)",(&item,&conversation,activity)).unwrap();
        connection.execute("INSERT INTO conversation_turns(id,conversation_id,user_item_id,ordinal,harness_id,started_at,created_at) VALUES(?1,?2,?3,1,'codex',?4,?4)",(&turn,&conversation,&item,activity)).unwrap();
    }
    run
}
#[test]
fn a_healthy_first_page_cannot_starve_a_later_stalled_run() {
    let world = world();
    for number in 0..25 {
        row(&world, number, false);
    }
    let target = row(&world, 99, true);
    for _ in 0..4 {
        world.engine.health_with(|_| true).unwrap();
    }
    assert_eq!(
        world.run_text(&target, "COALESCE(pause_code,'none')"),
        "agent_stalled"
    );
}
#[test]
fn inactive_account_rows_cannot_hide_active_work_before_the_page_limit() {
    let world = world();
    for number in 0..25 {
        row(&world, number, false);
    }
    let connection = world.store.lock_connection().unwrap();
    connection.execute_batch("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('inactive','i@example.test',1,1); UPDATE runs SET user_id='inactive';").unwrap();
    drop(connection);
    let target = row(&world, 99, true);
    world.engine.health_with(|_| true).unwrap();
    assert_eq!(
        world.run_text(&target, "COALESCE(pause_code,'none')"),
        "agent_stalled"
    );
}
#[test]
fn health_never_observes_another_accounts_thread_or_worktree() {
    let world = world();
    let target = row(&world, 1, false);
    world.store.lock_connection().unwrap().execute_batch("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('other','o@example.test',1,1); UPDATE threads SET user_id='other';").unwrap();
    let probes = std::cell::Cell::new(0);
    world
        .engine
        .health_with(|_| {
            probes.set(probes.get() + 1);
            true
        })
        .unwrap();
    assert_eq!(probes.get(), 0, "foreign workspace must never be observed");
    assert_eq!(
        world.run_text(&target, "COALESCE(pause_code,'none')"),
        "workspace_removed"
    );
}
#[test]
fn signout_between_observation_and_pause_prevents_any_run_mutation() {
    let world = world();
    let target = row(&world, 1, false);
    world
        .engine
        .health_with(|_| {
            *world.effects.account.lock().unwrap() = None;
            false
        })
        .unwrap();
    assert_eq!(world.run_text(&target, "phase"), "running");
    assert_eq!(
        world.run_text(&target, "COALESCE(pause_code,'none')"),
        "none"
    );
}
#[test]
fn signed_out_health_skips_database_reads_normally() {
    let world = world();
    *world.effects.account.lock().unwrap() = None;
    assert!(world.store.shutdown_close_and_checkpoint());
    assert!(world
        .engine
        .health_with(|_| panic!("no signed-out filesystem probe"))
        .is_ok());
}

#[test]
fn unavailable_account_authority_is_an_error_before_any_database_or_workspace_access() {
    use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
    struct Unavailable;
    impl AuthSessionPort for Unavailable {
        fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
            Err(AccountError::Unavailable)
        }
    }
    let world = world();
    assert!(world.store.shutdown_close_and_checkpoint());
    assert!(world
        .engine
        .health_with_account(|_| panic!("authority before filesystem"), &Unavailable)
        .is_err());
}
