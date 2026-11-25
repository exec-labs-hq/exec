use crate::store::{test_support::store_with_conversation, Store, Thread};

const OWNER: &str = "user-1";
const CUTOFF: i64 = 10;

fn mutate(store: &Store, sql: &str) {
    store.lock_connection().unwrap().execute_batch(sql).unwrap();
}

fn candidates(store: &Store, user: &str, cutoff: i64, after: &str, limit: i64) -> Vec<Thread> {
    store
        .inactive_worktree_candidates(user, cutoff, after, limit)
        .unwrap()
}

fn ids(rows: Vec<Thread>) -> Vec<String> {
    rows.into_iter().map(|thread| thread.id).collect()
}

#[test]
fn inactivity_candidates_scope_ownership_and_apply_safety_filters_before_paging() {
    let store = store_with_conversation();
    mutate(&store, "
        UPDATE threads SET last_active=10 WHERE id='thread-1';
        INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-2','other@example.test',1,1);
        INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
          VALUES('foreign-repo','user-2','Other','local','/tmp/other','main',1,1),
                ('primary','user-1','Primary','local','/tmp/primary','main',1,1),
                ('deleted-repo','user-1','Removed','local','/tmp/removed','main',1,1);
        UPDATE repositories SET deleted_at=2 WHERE id='deleted-repo';
        INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,pinned)
          VALUES('foreign','foreign-repo','user-2','Other',1,1,1,'f','/tmp/f',0),
                ('inactive','repository-1','user-1','Inactive',1,1,1,'i','/tmp/i',0),
                ('new-created','repository-1','user-1','Created',1,11,1,'c','/tmp/c',0),
                ('new-updated','repository-1','user-1','Updated',1,1,11,'u','/tmp/u',0),
                ('pinned','repository-1','user-1','Pinned',1,1,1,'p','/tmp/p',1),
                ('selected','repository-1','user-1','Selected',1,1,1,'s','/tmp/s',0),
                ('duplicate-a','repository-1','user-1','Shared A',1,1,1,'a','/tmp/shared',0),
                ('duplicate-b','foreign-repo','user-2','Shared B',1,1,1,'b','/tmp/shared',0),
                ('empty','repository-1','user-1','No path',1,1,1,'e','',0),
                ('primary','primary','user-1','Primary',1,1,1,'main','/tmp/primary',0),
                ('removed','deleted-repo','user-1','Removed',1,1,1,'r','/tmp/r',0);",
    );
    store
        .record_repository_user_navigation(OWNER, "repository-1", "selected", 1_000)
        .unwrap();

    assert_eq!(ids(candidates(&store, OWNER, 9, "", 64)), ["inactive"]);
    assert_eq!(ids(candidates(&store, OWNER, CUTOFF, "", 1)), ["inactive"]);
    assert_eq!(
        ids(candidates(&store, OWNER, CUTOFF, "inactive", 1)),
        ["thread-1"]
    );
    assert!(candidates(&store, OWNER, CUTOFF, "thread-1", 64).is_empty());
    assert!(candidates(&store, OWNER, CUTOFF, "", -1).is_empty());
    assert_eq!(
        ids(candidates(&store, "user-2", CUTOFF, "", 64)),
        ["foreign"]
    );
}

#[test]
fn inactivity_claim_rejects_late_selection_even_after_the_user_switches_away() {
    let store = store_with_conversation();
    let thread = candidates(&store, OWNER, CUTOFF, "", 1).remove(0);
    mutate(&store, "
        INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
        VALUES('thread-2','repository-1','user-1','Second',1,1,1,'b','/tmp/b');",
    );
    store
        .record_repository_user_navigation(OWNER, "repository-1", "thread-1", 11_000)
        .unwrap();
    store
        .record_repository_user_navigation(OWNER, "repository-1", "thread-2", 12_000)
        .unwrap();

    assert!(!store
        .claim_inactive_worktree_archive(OWNER, &thread, CUTOFF)
        .unwrap());
    assert!(store.thread(OWNER, "thread-1").unwrap().is_some());
    assert!(candidates(&store, OWNER, CUTOFF, "", 64).is_empty());
}

#[test]
fn inactivity_claim_is_compare_and_swap_on_the_exact_owned_checkout() {
    let store = store_with_conversation();
    let old = candidates(&store, OWNER, CUTOFF, "", 1).remove(0);
    mutate(
        &store,
        "UPDATE threads SET updated_at=2,worktree_path='/tmp/repointed' WHERE id='thread-1';",
    );
    assert!(!store
        .claim_inactive_worktree_archive(OWNER, &old, CUTOFF)
        .unwrap());
    let current = candidates(&store, OWNER, CUTOFF, "", 1).remove(0);
    assert!(!store
        .claim_inactive_worktree_archive("unknown-owner", &current, CUTOFF)
        .unwrap());
    assert!(store
        .claim_inactive_worktree_archive(OWNER, &current, CUTOFF)
        .unwrap());
    assert!(!store
        .claim_inactive_worktree_archive(OWNER, &current, CUTOFF)
        .unwrap());
    let state: String = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT state FROM threads WHERE id='thread-1'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(state, "archiving");
}

const LOOP: &str = "
    INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,time_limit_seconds,created_at_ms,updated_at_ms)
    VALUES('loop-1','user-1','','repository-1','loop','Loop','Keep working',3600,1,1);";

const RUN: &str = "
    INSERT INTO runs(id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,
                     phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms)
    VALUES('run-1','user-1','','repository-1',1,'chat','thread-1','conversation-1','running','Work',3600,1,1,1);";

const START: &str = "
    INSERT INTO agent_start_requests(idempotency_key,user_id,repository_id,spec_json,spec_sha256,
                                     thread_id,conversation_id,state,deadline_at_ms,tags,created_at_ms,updated_at_ms)
    VALUES('start-1','user-1','repository-1','{}',printf('%064d',0),'thread-1','conversation-1','accepted',10,'',1,1);";

const LEASE: &str = "
    UPDATE runs SET phase='settled',outcome='succeeded' WHERE id='run-1';
    INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms)
    VALUES('worker-1','run-1','builtin_reviewer','Reviewer',0,'mutating','Review','Work','active',1,1,1);
    INSERT INTO worktree_write_lease_fences(worktree_key,last_fence,updated_at_ms) VALUES('thread-1',1,1);
    INSERT INTO worktree_write_leases(worktree_key,run_id,holder_worker_id,holder_generation,lease_kind,fence,acquired_at_ms,expires_at_ms)
    VALUES('thread-1','run-1','worker-1',1,'worker',1,1,NULL);";

#[test]
fn inactivity_claim_rechecks_new_durable_owners() {
    for (label, sql) in [
        ("run", RUN.to_owned()),
        ("pending start", START.to_owned()),
        ("loop association", format!("{LOOP} UPDATE threads SET loop_id='loop-1' WHERE id='thread-1';")),
        ("paused loop run", format!("{LOOP}{RUN} UPDATE runs SET loop_id='loop-1',loop_version=1,phase='settled',outcome='stopped' WHERE id='run-1';")),
        ("live write lease", format!("{RUN}{LEASE}")),
    ] {
        let store = store_with_conversation();
        let thread = candidates(&store, OWNER, CUTOFF, "", 1).remove(0);
        mutate(&store, &sql);

        assert!(candidates(&store, OWNER, CUTOFF, "", 1).is_empty(), "{label}");
        assert!(!store.claim_inactive_worktree_archive(OWNER, &thread, CUTOFF).unwrap(), "{label}");
        assert!(store.thread(OWNER, "thread-1").unwrap().is_some(), "{label}");
    }
}

#[test]
fn closed_starts_and_expired_leases_do_not_keep_an_inactive_worktree_forever() {
    let store = store_with_conversation();
    mutate(
        &store,
        &format!(
            "{RUN}{LEASE}{START} UPDATE worktree_write_leases SET expires_at_ms=2;
         UPDATE agent_start_requests SET closed_at_ms=2 WHERE idempotency_key='start-1';"
        ),
    );
    assert_eq!(ids(candidates(&store, OWNER, CUTOFF, "", 64)), ["thread-1"]);
}

#[test]
fn restoring_an_archived_checkout_starts_a_new_inactivity_period() {
    let store = store_with_conversation();
    mutate(&store, "UPDATE threads SET state='archived',archived_at=2,archive_commit='snapshot' WHERE id='thread-1';");
    store
        .restore_archived_thread(OWNER, "thread-1", "snapshot", "/tmp/thread-1")
        .unwrap();

    assert!(candidates(&store, OWNER, CUTOFF, "", 64).is_empty());
    let restored = store.thread(OWNER, "thread-1").unwrap().unwrap();
    assert_eq!(restored.last_active, 1);
    assert!(restored.updated_at > CUTOFF);
}
