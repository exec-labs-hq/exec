use crate::loops::LoopSlug;
use crate::store::loops::{CreateUnscheduledLoop, LoopScheduleAdmission, LoopScheduleUpdate};
use crate::store::Store;

use super::{Schedule, ScheduleState, ALL_WEEKDAYS};

fn fixture() -> Store {
    let store = Store::open_in_memory().expect("in-memory store");
    store
        .lock_connection()
        .expect("fixture connection")
        .execute_batch(
            "
             INSERT INTO users(id,email,updated_at,last_seen_at)
             VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(
               id,user_id,name,origin,path,base_branch,created_at,updated_at
             ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repository-1','user-1','Thread',10,1,1,'main','/tmp/exec-thread');
             INSERT INTO worktree_write_lease_fences(thread_id,next_fence)
             VALUES('thread-1',23);",
        )
        .expect("fixture rows");
    store
}

fn schedule() -> Schedule {
    Schedule {
        times: vec!["09:30".into()],
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    }
}

fn configured_loop(store: &Store) -> (String, i64) {
    let slug = LoopSlug::parse("scheduled-thread-boundary").expect("valid Loop slug");
    let loop_record = store
        .create_unscheduled_loop(&CreateUnscheduledLoop {
            id: "loop-1",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            name: "Keep an existing repository thread",
            goal: "Run only through the active repository thread.",
            now_ms: 1_700_000_000_000,
        })
        .expect("create Loop");
    let schedule = store
        .set_loop_schedule(
            "user-1",
            &loop_record.id,
            LoopScheduleUpdate {
                settings: crate::loops::settings::LoopSettings::codex_for_tests(),
                expected_version: loop_record.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                time_limit_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .expect("configure Loop schedule");
    (
        loop_record.id,
        schedule.next_due_at_ms.expect("enabled schedule due time"),
    )
}

#[derive(Debug, PartialEq, Eq)]
struct ThreadWorktreeSnapshot {
    thread_count: i64,
    thread: ThreadSnapshot,
    lease_count: i64,
    fence: (i64, i64),
}

#[derive(Debug, PartialEq, Eq)]
struct ThreadSnapshot {
    id: String,
    repository_id: Option<String>,
    user_id: String,
    title: String,
    pinned: i64,
    last_active: i64,
    created_at: i64,
    updated_at: i64,
    deleted_at: Option<i64>,
    branch: String,
    worktree_path: String,
    state: String,
    archive_commit: Option<String>,
    archived_at: Option<i64>,
    kind: String,
    last_active_conversation_id: Option<String>,
}

fn thread_worktree_snapshot(store: &Store) -> ThreadWorktreeSnapshot {
    let connection = store.lock_connection().expect("snapshot connection");
    let thread = connection
        .query_row(
            "SELECT id,repository_id,user_id,title,pinned,last_active,created_at,updated_at,
                    deleted_at,branch,worktree_path,state,archive_commit,archived_at,kind,
                    last_active_conversation_id
             FROM threads WHERE id='thread-1'",
            [],
            |row| {
                Ok(ThreadSnapshot {
                    id: row.get(0)?,
                    repository_id: row.get(1)?,
                    user_id: row.get(2)?,
                    title: row.get(3)?,
                    pinned: row.get(4)?,
                    last_active: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                    deleted_at: row.get(8)?,
                    branch: row.get(9)?,
                    worktree_path: row.get(10)?,
                    state: row.get(11)?,
                    archive_commit: row.get(12)?,
                    archived_at: row.get(13)?,
                    kind: row.get(14)?,
                    last_active_conversation_id: row.get(15)?,
                })
            },
        )
        .expect("fixture thread");
    let thread_count = connection
        .query_row("SELECT COUNT(*) FROM threads", [], |row| row.get(0))
        .expect("thread count");
    let lease_count = connection
        .query_row("SELECT COUNT(*) FROM worktree_write_leases", [], |row| {
            row.get(0)
        })
        .expect("lease count");
    let fence = connection
        .query_row(
            "SELECT COUNT(*),next_fence FROM worktree_write_lease_fences WHERE thread_id='thread-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("fence state");
    ThreadWorktreeSnapshot {
        thread_count,
        thread,
        lease_count,
        fence,
    }
}

#[test]
fn scheduled_admission_never_touches_a_thread_or_a_worktree() {
    let store = fixture();
    let (loop_id, scheduled_for_ms) = configured_loop(&store);
    let before = thread_worktree_snapshot(&store);

    let outcome = store
        .admit_loop("user-1", &loop_id, scheduled_for_ms, scheduled_for_ms + 1)
        .expect("schedule admission");

    assert!(matches!(outcome, LoopScheduleAdmission::Admitted(_)));
    assert_eq!(thread_worktree_snapshot(&store), before);
}

const LOOP_SCHEDULE_RUNTIME_SOURCES: &[(&str, &str)] = &[
    ("runner.rs", include_str!("runner.rs")),
    ("runtime.rs", include_str!("runtime.rs")),
    ("scheduler.rs", include_str!("scheduler.rs")),
    ("notifications.rs", include_str!("notifications.rs")),
];

fn assert_runtime_omits(entry_points: &[&str]) {
    for (path, source) in LOOP_SCHEDULE_RUNTIME_SOURCES {
        for entry_point in entry_points {
            assert!(
                !source.contains(entry_point),
                "Loop schedule runtime {path} must not call {entry_point}",
            );
        }
    }
}

#[test]
fn loop_schedule_runtime_has_no_worktree_allocation_entry_points() {
    assert_runtime_omits(&[
        "allocate_worktree_path",
        "prepare_holding_workspace",
        "provision_worktree",
        "git worktree add",
    ]);
}

#[test]
fn loop_schedule_runtime_has_no_worktree_reclamation_entry_points() {
    assert_runtime_omits(&[
        "reclaimable_loop_workspaces",
        "reaper::pass",
        "git worktree remove",
        "remove_dir_all",
    ]);
}
