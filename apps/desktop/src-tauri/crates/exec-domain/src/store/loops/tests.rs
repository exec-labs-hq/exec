use super::*;
use crate::store::tests::store_with_conversation;

const NOW: i64 = 1_757_000_000_000;

fn goal_loop(store: &Store, id: &str) -> LoopRecord {
    store
        .create_loop(
            "user-1",
            &NewLoop {
                id: id.to_string(),
                organization_id: "org-1".into(),
                project_id: "repository-1".into(),
                name: "Reduce flaky tests".into(),
                objective: "Find and fix the flakiest test.".into(),
                loop_type: LoopType::Goal,
                schedule: None,
                max_run_seconds: 7200,
                next_due_at_ms: None,
            },
            NOW,
        )
        .unwrap()
}

fn run_of(store: &Store, loop_id: &str) -> RunRecord {
    store
        .list_loop_runs("user-1", loop_id, 10, None)
        .unwrap()
        .into_iter()
        .next()
        .expect("the Loop has a Run")
}

/// A Goal Loop that was created without admitting its first Run would look
/// like it is working while doing nothing, so both land together or neither
/// does.
#[test]
fn creating_a_goal_loop_admits_its_first_run_and_queues_the_work() {
    let store = store_with_conversation();
    let created = goal_loop(&store, "loop-1");
    assert_eq!(created.version, 1);
    let run = run_of(&store, "loop-1");
    assert_eq!(run.status, RunStatus::Queued);
    assert_eq!(run.trigger_kind, TriggerKind::GoalInitial);
    assert_eq!(
        run.name, "Reduce flaky tests",
        "a Run snapshots what it was asked to do, so later edits cannot rewrite history",
    );
}

/// The whole point of an activation key: the same trigger, however many
/// times it is delivered, is one Run.
#[test]
fn a_repeated_trigger_returns_the_run_it_already_created() {
    let store = store_with_conversation();
    goal_loop(&store, "loop-1");
    let run = run_of(&store, "loop-1");
    store
        .stop_loop_run("user-1", &run.id, run.version, NOW)
        .unwrap();

    let first = store
        .start_loop_run("user-1", "loop-1", "request-1", NOW)
        .unwrap();
    let repeat = store
        .start_loop_run("user-1", "loop-1", "request-1", NOW)
        .unwrap();
    let Admission::Admitted(admitted) = first else {
        panic!("the first request should admit a Run: {first:?}");
    };
    assert_eq!(repeat, Admission::Existing(admitted));
}

/// A ready Run holds its Loop's only active place until it is settled, and a
/// person needs to be told why the next occurrence did not start.
#[test]
fn a_second_occurrence_is_skipped_and_the_reason_is_recorded() {
    let store = store_with_conversation();
    goal_loop(&store, "loop-1");
    let outcome = store
        .admit_scheduled_occurrence(
            "user-1",
            "loop-1",
            NOW + 60_000,
            &[],
            Some(NOW + 120_000),
            NOW,
        )
        .unwrap();
    assert_eq!(outcome, Admission::Skipped(SkipReason::RunAlreadyQueued));

    let connection = store.lock_connection().unwrap();
    let (decision, reason): (String, String) = connection
        .query_row(
            "SELECT decision, reason_code FROM loop_admission_decisions \
             WHERE loop_id = 'loop-1' ORDER BY id DESC LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        (decision.as_str(), reason.as_str()),
        ("skipped", "run_already_queued")
    );
}

/// The bug this prevents: a Mac that slept through a Run's time limit wakes
/// up with its capacity held by Runs that are already over, and admits
/// nothing until somebody notices.
#[test]
fn a_ready_run_past_its_deadline_stops_holding_capacity() {
    let store = store_with_conversation();
    goal_loop(&store, "loop-1");
    let run = run_of(&store, "loop-1");
    let claimed = store
        .claim_loop_job("user-1", "worker-1", NOW)
        .unwrap()
        .expect("the queued job is claimable");
    store
        .settle_loop_run_ready(
            "user-1",
            &run.id,
            "worker-1",
            claimed.fence,
            &ReportRecord {
                relative_path: "loop-1/runs/run-1/report.md".into(),
                byte_length: 42,
                sha256: "a".repeat(64),
                commit_sha: None,
            },
            NOW,
        )
        .unwrap();

    let connection = store.lock_connection().unwrap();
    let before = host_executing(&connection, "user-1", NOW).unwrap();
    let after = host_executing(&connection, "user-1", NOW + 7200 * 1000 + 1).unwrap();
    drop(connection);
    assert_eq!((before, after), (1, 0));

    let changed = store
        .reconcile_loop_state("user-1", NOW + 7200 * 1000 + 1)
        .unwrap();
    assert_eq!(changed, 1);
    assert_eq!(
        run_of(&store, "loop-1").status,
        RunStatus::TimeLimitExceeded
    );
}

/// A worker whose lease expired may still be running. It must not be able to
/// settle a Run that somebody else now owns.
#[test]
fn a_worker_that_lost_its_claim_cannot_settle_the_run() {
    let store = store_with_conversation();
    goal_loop(&store, "loop-1");
    let run = run_of(&store, "loop-1");
    let stale = store
        .claim_loop_job("user-1", "worker-1", NOW)
        .unwrap()
        .expect("the queued job is claimable");

    // The lease expires and recovery hands the job back to the queue.
    store
        .reconcile_loop_state("user-1", NOW + LEASE_MS + 1)
        .unwrap();
    assert!(!store
        .renew_loop_job(&run.id, "worker-1", stale.fence, NOW + LEASE_MS + 2)
        .unwrap());

    let settled = store
        .settle_loop_run_ready(
            "user-1",
            &run.id,
            "worker-1",
            stale.fence,
            &ReportRecord {
                relative_path: "loop-1/runs/run-1/report.md".into(),
                byte_length: 42,
                sha256: "a".repeat(64),
                commit_sha: None,
            },
            NOW + LEASE_MS + 2,
        )
        .unwrap();
    assert!(!settled, "a fenced-out worker must not settle the Run");
    assert_eq!(run_of(&store, "loop-1").status, RunStatus::Queued);
}

/// An offline burst must not become a queue of messages that have to be
/// replayed in order. One target has one message, and it is always current.
#[test]
fn projections_coalesce_and_a_superseded_acknowledgement_does_not_drop_new_state() {
    let store = store_with_conversation();
    goal_loop(&store, "loop-1");
    let run = run_of(&store, "loop-1");

    let claimed = store
        .claim_loop_sync("user-1", "sync-1", NOW)
        .unwrap()
        .expect("there is work to publish");
    // While that request is in flight the Run moves on, superseding it.
    store
        .stop_loop_run("user-1", &run.id, run.version, NOW + 1)
        .unwrap();

    let rows: i64 = {
        let connection = store.lock_connection().unwrap();
        connection
            .query_row(
                "SELECT COUNT(*) FROM loop_sync_outbox WHERE target_kind = 'run'",
                [],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!(rows, 1, "one target has one message, never a backlog");

    if claimed.target == SyncTarget::Run {
        store
            .acknowledge_loop_sync(
                SyncTarget::Run,
                &claimed.target_id,
                claimed.payload_version,
                NOW + 2,
            )
            .unwrap();
        let connection = store.lock_connection().unwrap();
        let state: String = connection
            .query_row(
                "SELECT state FROM loop_sync_outbox WHERE target_kind = 'run'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            state, "pending",
            "acknowledging the version that was sent must not discard the newer one",
        );
    }
}

/// A Mac asleep for a week owes its owner one Run and an explanation for the
/// days it missed. Without the explanation, "it did not run on Tuesday" is
/// unanswerable, which is the single most common question a scheduler gets.
#[test]
fn missed_occurrences_are_recorded_not_silently_dropped() {
    let store = store_with_conversation();
    goal_loop(&store, "loop-1");
    let run = run_of(&store, "loop-1");
    store
        .stop_loop_run("user-1", &run.id, run.version, NOW)
        .unwrap();

    store
        .admit_scheduled_occurrence(
            "user-1",
            "loop-1",
            NOW + 60_000,
            &[
                MissedOccurrence {
                    occurrence_ms: Some(NOW - 60_000),
                    reason: SkipReason::ExecUnavailable,
                },
                MissedOccurrence {
                    occurrence_ms: Some(NOW - 120_000),
                    reason: SkipReason::ExecUnavailable,
                },
                MissedOccurrence {
                    occurrence_ms: None,
                    reason: SkipReason::NonexistentLocalTime,
                },
            ],
            None,
            NOW + 60_000,
        )
        .unwrap();

    let connection = store.lock_connection().unwrap();
    let skipped: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM loop_admission_decisions \
             WHERE loop_id = 'loop-1' AND decision = 'skipped' \
               AND reason_code IN ('exec_unavailable', 'nonexistent_local_time')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(skipped, 3, "each missed day is accounted for");
    // A count cannot answer "why did this not run on Tuesday". The moment
    // each missed occurrence was due is recorded with it, and the one that
    // had no moment - the day the clocks skipped it - says so instead of
    // inventing one.
    let dated: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM loop_admission_decisions \
             WHERE loop_id = 'loop-1' AND reason_code = 'exec_unavailable' \
               AND occurrence_ms IS NOT NULL",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        dated, 2,
        "a missed occurrence carries the moment it was due"
    );
    let admitted: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM loop_admission_decisions \
             WHERE loop_id = 'loop-1' AND decision = 'admitted'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        admitted, 2,
        "the Goal Run and the caught-up occurrence, not four"
    );
}

/// Removing a Project is a tombstone, not a delete, so admission has to ask.
/// Otherwise a Loop keeps preparing worktrees inside a Project its owner
/// believes is gone.
#[test]
fn a_removed_project_stops_admitting_runs() {
    let store = store_with_conversation();
    goal_loop(&store, "loop-1");
    let run = run_of(&store, "loop-1");
    store
        .stop_loop_run("user-1", &run.id, run.version, NOW)
        .unwrap();
    store
        .soft_delete_repository("user-1", "repository-1")
        .unwrap();

    assert_eq!(
        store
            .start_loop_run("user-1", "loop-1", "request-1", NOW + 1)
            .unwrap(),
        Admission::Skipped(SkipReason::ProjectUnavailable),
    );
}

/// Two people cloning one repository, one over SSH and one over HTTPS, are
/// working on the same Project and have to reach the same record.
#[test]
fn a_remote_normalizes_to_one_shared_identity() {
    let cases = [
        ("git@github.com:Acme/Repo.git", "github.com/Acme/Repo"),
        ("https://github.com/Acme/Repo.git", "github.com/Acme/Repo"),
        ("https://GitHub.com/Acme/Repo", "github.com/Acme/Repo"),
        ("ssh://git@github.com/Acme/Repo.git", "github.com/Acme/Repo"),
        ("https://user@github.com/Acme/Repo/", "github.com/Acme/Repo"),
        ("", ""),
        ("   ", ""),
    ];
    for (input, expected) in cases {
        assert_eq!(canonical_remote(input), expected, "normalizing {input}");
    }
    // Path case is preserved: many hosts are case-sensitive there, so folding
    // it would merge two genuinely different repositories.
    assert_ne!(
        canonical_remote("git@github.com:acme/repo.git"),
        canonical_remote("git@github.com:Acme/Repo.git"),
    );
}

/// Insert a Run directly, which is the only way to build the histories
/// these tests are about without running a worker. The schema's own checks
/// still apply, so a `ready` Run gets the start and deadline a real one
/// would have.
fn seed_run(store: &Store, id: &str, loop_id: &str, status: &str, created_at_ms: i64) {
    seed_run_in(store, id, loop_id, "repository-1", status, created_at_ms);
}

fn seed_run_in(
    store: &Store,
    id: &str,
    loop_id: &str,
    project_id: &str,
    status: &str,
    created_at_ms: i64,
) {
    let connection = store.lock_connection().unwrap();
    let live = status == "ready";
    connection
        .execute(
            "INSERT INTO loop_runs(id, loop_id, user_id, organization_id, repository_id, \
               trigger_kind, activation_key, status, version, definition_version, \
               snapshot_name, snapshot_objective, snapshot_max_run_seconds, \
               report_timestamp_ms, started_at_ms, deadline_at_ms, terminal_at_ms, \
               reason_code, created_at_ms, updated_at_ms) \
             VALUES(?1, ?2, 'user-1', 'org-1', ?6, 'run_now', ?1, ?3, 1, 1, \
               'Seeded', 'Objective', 3600, ?4, ?7, ?8, ?5, 'seeded', ?4, ?4)",
            params![
                id,
                loop_id,
                status,
                created_at_ms,
                if matches!(status, "failed" | "time_limit_exceeded" | "stopped") {
                    Some(created_at_ms)
                } else {
                    None
                },
                project_id,
                live.then_some(created_at_ms),
                live.then_some(created_at_ms + 3600 * 1000),
            ],
        )
        .unwrap();
}

/// A Loop on a Project, with no Run of its own, so a test can fill a
/// Project's execution slots without tripping the one-Run-per-Loop rule.
fn filler_loop(store: &Store, id: &str, project_id: &str) {
    store
        .create_loop(
            "user-1",
            &NewLoop {
                id: id.to_string(),
                organization_id: "org-1".into(),
                project_id: project_id.to_string(),
                name: id.into(),
                objective: "Objective".into(),
                loop_type: LoopType::Scheduled,
                schedule: Some(Schedule {
                    local_time: "09:00".into(),
                    weekdays: 127,
                    timezone: "UTC".into(),
                }),
                max_run_seconds: 3600,
                next_due_at_ms: Some(NOW + 86_400_000),
            },
            NOW,
        )
        .unwrap();
}

/// Fill a Project's execution slots with live Runs, one Loop each.
fn saturate(store: &Store, project_id: &str, prefix: &str) {
    for index in 0..PROJECT_EXECUTION_LIMIT {
        let loop_id = format!("{prefix}-loop-{index}");
        filler_loop(store, &loop_id, project_id);
        seed_run_in(
            store,
            &format!("{prefix}-live-{index}"),
            &loop_id,
            project_id,
            "ready",
            NOW - 1_000,
        );
    }
}

/// Waiting is not the same as being refused.
///
/// The ten-Run limit is an execution limit: how much may be prepared and
/// live at once. It used to be enforced at admission, which quietly turned
/// it into a hard ceiling on how much work a Project could ever be asked to
/// do - the eleventh occurrence was dropped, with a reason nobody would see
/// until they went looking for why last night did nothing. A trigger that
/// arrives while a Project is busy must still produce a Run; the dispatcher
/// decides when it starts.
#[test]
fn a_trigger_that_arrives_while_a_project_is_busy_waits_instead_of_being_dropped() {
    let store = store_with_conversation();
    saturate(&store, "repository-1", "busy");
    {
        let connection = store.lock_connection().unwrap();
        assert_eq!(
            host_executing(&connection, "user-1", NOW).unwrap(),
            PROJECT_EXECUTION_LIMIT,
            "the Project is at its execution limit",
        );
    }

    // Creating the Loop admits its first Run, at capacity.
    goal_loop(&store, "loop-1");
    let waiting = run_of(&store, "loop-1");
    assert_eq!(
        waiting.status,
        RunStatus::Queued,
        "the Run exists and is waiting, not discarded",
    );

    // And it stays waiting: the dispatcher starts nothing while the
    // Project has nothing free.
    assert!(
        store
            .claim_loop_job("user-1", "worker-1", NOW)
            .unwrap()
            .is_none(),
        "a full Project starts nothing",
    );

    // One live Run finishes, and the waiting Run starts by itself - no new
    // trigger, nothing for a person to do.
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE loop_runs SET status = 'stopped', terminal_at_ms = ?1, \
               reason_code = 'stopped_by_person' WHERE id = 'busy-live-0'",
            params![NOW],
        )
        .unwrap();
    let claimed = store
        .claim_loop_job("user-1", "worker-1", NOW)
        .unwrap()
        .expect("the freed slot starts the Run that was waiting");
    assert_eq!(claimed.run.id, waiting.id);
}

/// One saturated Project must not stop every other Project.
///
/// The per-Project limit used to be checked on the winner of the candidate
/// query, which is head-of-line blocking by construction: the oldest
/// waiting Run belonging to a full Project is picked, rejected, and picked
/// again on the next pass, while a Run on an idle Project waits behind it
/// forever. A full Project is now not a candidate at all.
#[test]
fn a_full_project_does_not_block_another_projects_run() {
    let store = store_with_conversation();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO repositories(id, user_id, name, origin, path, base_branch, \
               created_at, updated_at) \
             VALUES('repository-2', 'user-1', 'Other', 'local', '/tmp/other', 'main', 1, 1)",
            [],
        )
        .unwrap();
    saturate(&store, "repository-1", "busy");

    // The full Project's waiting Run is the oldest, so it wins every
    // ordering that does not exclude it.
    filler_loop(&store, "loop-waiting", "repository-1");
    seed_run_in(
        &store,
        "waiting-full",
        "loop-waiting",
        "repository-1",
        "queued",
        NOW - 4_000,
    );
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO loop_run_jobs(run_id, state, attempt, fence, not_before_ms, \
               created_at_ms, updated_at_ms) \
             VALUES('waiting-full', 'queued', 0, 0, ?1, ?1, ?1)",
            params![NOW - 4_000],
        )
        .unwrap();

    let second = store
        .create_loop(
            "user-1",
            &NewLoop {
                id: "loop-2".into(),
                organization_id: "org-1".into(),
                project_id: "repository-2".into(),
                name: "Other Project".into(),
                objective: "Something else entirely.".into(),
                loop_type: LoopType::Goal,
                schedule: None,
                max_run_seconds: 7200,
                next_due_at_ms: None,
            },
            NOW,
        )
        .unwrap();

    let claimed = store
        .claim_loop_job("user-1", "worker-1", NOW)
        .unwrap()
        .expect("the idle Project's Run is claimable");
    assert_eq!(
        claimed.run.loop_id, second.id,
        "the idle Project starts, and the saturated one keeps waiting",
    );
}

/// A blocked Run waits for a person, and a person may take days. Charging
/// it an execution slot was how ten blocked Runs could stop a Project from
/// ever running anything again. Its disk is bounded by retention instead,
/// which is a different question with a different answer.
#[test]
fn a_blocked_run_never_holds_an_execution_slot() {
    let store = store_with_conversation();
    goal_loop(&store, "loop-1");
    for index in 0..PROJECT_EXECUTION_LIMIT {
        seed_run(
            &store,
            &format!("blocked-{index}"),
            "loop-1",
            "blocked",
            NOW - 1000,
        );
    }
    // Holding a real worktree, which is the case that used to count. Disk
    // is the reaper's problem; execution slots are not.
    seed_workspace(&store, "loop-1", "blocked-0", true, NOW);
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        host_executing(&connection, "user-1", NOW).unwrap(),
        0,
        "nothing is executing: blocked Runs are waiting for a person",
    );
    drop(connection);
    assert!(
        store
            .claim_loop_job("user-1", "worker-1", NOW)
            .unwrap()
            .is_some(),
        "and the Project can still start work",
    );
}

/// Give a Loop a workspace on disk, a Thread that points at it, and a
/// committed report for the Run that used it last, which is the state every
/// reclaim decision reads.
fn seed_workspace(store: &Store, loop_id: &str, run_id: &str, provisioned: bool, at_ms: i64) {
    let connection = store.lock_connection().unwrap();
    let thread_id = loop_workspace_thread_id(loop_id);
    connection
        .execute(
            "INSERT INTO threads(id, repository_id, user_id, title, last_active, \
               created_at, updated_at, branch, worktree_path) \
             VALUES(?1, 'repository-1', 'user-1', 'Run', 1, 1, 1, ?1, ?2)",
            params![thread_id, format!("/tmp/{thread_id}")],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO loop_workspaces(loop_id, thread_id, branch_name, state, \
               last_run_id, claim_fence, created_at_ms, updated_at_ms) \
             VALUES(?1, ?2, ?2, ?3, ?4, 1, ?5, ?5)",
            params![
                loop_id,
                thread_id,
                if provisioned {
                    "provisioned"
                } else {
                    "reserved"
                },
                run_id,
                at_ms
            ],
        )
        .unwrap();
    if provisioned {
        connection
            .execute(
                "INSERT INTO loop_run_reports(run_id, relative_path, byte_length, sha256, \
                   written_at_ms, commit_sha) \
                 VALUES(?1, '.exec/report.md', 42, ?2, ?3, ?4)",
                params![run_id, "a".repeat(64), at_ms, "b".repeat(40)],
            )
            .unwrap();
    }
}

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// A blocked Run holds no execution slot, so its disk has to be bounded by
/// something else. It is bounded by age alone: the workspace is the
/// evidence the person is being asked to look at, so a newer Run must
/// never evict it, and after a fortnight of prompts the report is in Git
/// either way.
#[test]
fn a_blocked_workspace_is_reclaimed_on_age_and_never_on_recency() {
    let store = store_with_conversation();
    filler_loop(&store, "loop-blocked", "repository-1");
    seed_run_in(
        &store,
        "blocked-1",
        "loop-blocked",
        "repository-1",
        "blocked",
        NOW - 30 * DAY_MS,
    );
    seed_workspace(&store, "loop-blocked", "blocked-1", true, NOW - 30 * DAY_MS);

    // Recent enough to still be somebody's business, and the only
    // workspace there is - so neither rule applies.
    let kept = store
        .reclaimable_loop_workspaces("user-1", 60 * DAY_MS, 1, NOW)
        .unwrap();
    assert!(
        kept.is_empty(),
        "a blocked Run inside the retention window keeps its workspace",
    );

    // Newer finished Runs must not evict it either, which is what the
    // per-Project rule would do.
    for index in 0..3 {
        let loop_id = format!("loop-finished-{index}");
        filler_loop(&store, &loop_id, "repository-1");
        seed_run_in(
            &store,
            &format!("finished-{index}"),
            &loop_id,
            "repository-1",
            "stopped",
            NOW - 1_000,
        );
        seed_workspace(
            &store,
            &loop_id,
            &format!("finished-{index}"),
            true,
            NOW - 1_000,
        );
    }
    let by_recency = store
        .reclaimable_loop_workspaces("user-1", 60 * DAY_MS, 1, NOW)
        .unwrap();
    assert!(
        by_recency.iter().all(|entry| entry.run_id != "blocked-1"),
        "a blocked Run is never evicted to make room for newer Runs",
    );

    // Past the window, it is reclaimable like anything else.
    let by_age = store
        .reclaimable_loop_workspaces("user-1", 14 * DAY_MS, 10, NOW)
        .unwrap();
    assert!(
        by_age.iter().any(|entry| entry.run_id == "blocked-1"),
        "past the retention window the disk comes back",
    );
}

/// A reservation is written before Git runs, so a preparation that failed
/// in between leaves a record pointing at a directory that never existed.
/// Nothing can be recovered from it, and while it stayed it kept a Thread
/// row offering to open a folder that was never there.
#[test]
fn a_reservation_with_no_workspace_behind_it_is_offered_for_forgetting() {
    let store = store_with_conversation();
    filler_loop(&store, "loop-phantom", "repository-1");
    seed_run_in(
        &store,
        "phantom-1",
        "loop-phantom",
        "repository-1",
        "blocked",
        NOW - 60_000,
    );
    seed_workspace(&store, "loop-phantom", "phantom-1", false, NOW - 60_000);

    assert!(
        store
            .unbacked_loop_reservations("user-1", NOW - 300_000)
            .unwrap()
            .is_empty(),
        "a reservation made moments ago may still be a workspace being created",
    );
    let stale = store.unbacked_loop_reservations("user-1", NOW).unwrap();
    assert_eq!(stale.len(), 1);
    assert_eq!(stale[0].run_id, "phantom-1");
    assert!(
        stale[0].report_commit_sha.is_none(),
        "there is nothing committed to lose",
    );

    // And it is never confused with a real workspace, which is what
    // retention is for.
    assert!(store
        .reclaimable_loop_workspaces("user-1", 0, 1, NOW)
        .unwrap()
        .iter()
        .all(|entry| entry.run_id != "phantom-1"));
}

/// Downtime has to be evidence, not inference.
///
/// The runtime used to measure availability with a monotonic clock, which
/// is reset by every restart and knows nothing about the hours the process
/// did not exist. This is the durable record it was replaced with: one row,
/// advanced by each pass, returning the moment it last saw one.
#[test]
fn availability_is_recorded_and_never_walks_backwards() {
    let store = store_with_conversation();
    assert_eq!(
        store.observe_loop_availability("user-1", NOW).unwrap(),
        None,
        "the first pass has nothing to compare against",
    );
    assert_eq!(
        store
            .observe_loop_availability("user-1", NOW + 30_000)
            .unwrap(),
        Some(NOW),
        "the previous moment is what a gap is measured from",
    );
    // A pass with an older clock reading - a corrected system clock, a
    // queued task settling late - must not rewrite history to be younger.
    assert_eq!(
        store
            .observe_loop_availability("user-1", NOW - 600_000)
            .unwrap(),
        Some(NOW + 30_000),
    );
    assert_eq!(
        store
            .observe_loop_availability("user-1", NOW + 60_000)
            .unwrap(),
        Some(NOW + 30_000),
    );
}

/// The reservation is what makes a worktree attributable to a Loop. Its
/// inner result carries real information, and the worker used to check only
/// whether the blocking task ran: a refused write looked exactly like a
/// successful one, and Git then created a workspace nothing durable owned.
#[test]
fn a_refused_workspace_reservation_reports_failure() {
    let store = store_with_conversation();
    assert!(
        store
            .reserve_loop_workspace(
                "loop-that-does-not-exist",
                "run-x",
                "thread-x",
                "branch-x",
                1,
                NOW
            )
            .is_err(),
        "a reservation for an unknown Loop is refused, and says so",
    );
    goal_loop(&store, "loop-1");
    let run = run_of(&store, "loop-1");
    let thread = loop_workspace_thread_id("loop-1");
    let first = store
        .reserve_loop_workspace("loop-1", &run.id, &thread, &thread, 1, NOW)
        .expect("the first Run of a Loop invents the workspace");
    assert_eq!(first.thread_id, thread);

    // The second Run is told the same identity rather than inventing its
    // own, which is what keeps one Loop to one checkout.
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE loop_runs SET status = 'stopped', terminal_at_ms = 1 WHERE id = ?1",
            params![run.id],
        )
        .unwrap();
    seed_run(&store, "run-2", "loop-1", "preparing", NOW + 1);
    let second = store
        .reserve_loop_workspace("loop-1", "run-2", "proposed-elsewhere", "elsewhere", 2, NOW)
        .expect("a later Run inherits the workspace");
    assert_eq!(second.thread_id, first.thread_id);
    assert_eq!(second.branch_name, first.branch_name);
}

/// Diagnostics have to distinguish work waiting behind a Project that is
/// legitimately busy from work waiting for no reason. One number for both
/// would report a healthy queue as a fault every time somebody is busy.
#[test]
fn queue_depths_separate_waiting_from_executing_and_explain_it() {
    let store = store_with_conversation();
    // A goal Loop starts a Run of its own, so the baseline is read rather
    // than assumed.
    goal_loop(&store, "loop-1");
    let baseline = store.loop_queue_depths("user-1", NOW).unwrap();
    filler_loop(&store, "loop-2", "repository-1");
    seed_run_in(&store, "queued-1", "loop-2", "repository-1", "queued", NOW);

    let depths = store.loop_queue_depths("user-1", NOW).unwrap();
    assert_eq!(depths.executing, baseline.executing);
    assert_eq!(depths.waiting, baseline.waiting + 1);
    assert_eq!(depths.oldest_waiting_at_ms, Some(NOW));
    assert_eq!(
        depths.projects_at_capacity, 0,
        "one Run executing is not a Project at its limit",
    );

    saturate(&store, "repository-1", "busy");
    let depths = store.loop_queue_depths("user-1", NOW).unwrap();
    assert_eq!(
        depths.projects_at_capacity, 1,
        "now the waiting Run has an explanation, and it is not a fault",
    );
}

/// A problem a person has dealt with has to be able to leave the list, and
/// a problem belonging to a deleted Loop must never be in it: opening it
/// leads nowhere.
///
/// This is what closes a notification without anybody dismissing it: the
/// condition source stops reporting the condition, and reconciliation does
/// the rest.
#[test]
fn attention_can_be_cleared_and_never_outlives_its_loop() {
    let store = store_with_conversation();
    let created = goal_loop(&store, "loop-1");
    seed_run(&store, "failed-1", "loop-1", "failed", NOW);
    seed_run(&store, "expired-1", "loop-1", "time_limit_exceeded", NOW);
    let waiting = store.open_loop_conditions("user-1").unwrap();
    assert_eq!(
        waiting.len(),
        2,
        "reaching a time limit is a Run that did not do what it was asked, \
         which is the same question as a failure",
    );

    store
        .acknowledge_loop_attention("user-1", "failed-1", NOW + 1)
        .unwrap();
    let waiting = store.open_loop_conditions("user-1").unwrap();
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0].run_id, "expired-1");
    assert_eq!(
        read_run(&store.lock_connection().unwrap(), "user-1", "failed-1")
            .unwrap()
            .unwrap()
            .status,
        RunStatus::Failed,
        "acknowledging records that somebody looked; it never rewrites history",
    );

    store
        .delete_loop("user-1", "loop-1", created.version, NOW + 2)
        .unwrap();
    assert!(
        store.open_loop_conditions("user-1").unwrap().is_empty(),
        "a deleted Loop leaves nothing behind that opens nowhere",
    );
}

/// A Loop that has run for a year has more history than one page, and the
/// second page has to continue from the first rather than from an offset
/// that shifts every time a Run is admitted.
#[test]
fn run_history_continues_from_the_last_row_rather_than_an_offset() {
    let store = store_with_conversation();
    goal_loop(&store, "loop-1");
    for index in 0..5 {
        seed_run(
            &store,
            &format!("old-{index}"),
            "loop-1",
            "stopped",
            NOW - 1000 * (index + 1),
        );
    }
    let first = store.list_loop_runs("user-1", "loop-1", 3, None).unwrap();
    assert_eq!(first.len(), 3);
    let last = first.last().unwrap();
    let second = store
        .list_loop_runs(
            "user-1",
            "loop-1",
            3,
            Some(RunCursor {
                created_at_ms: last.created_at_ms,
                id: last.id.clone(),
            }),
        )
        .unwrap();
    assert_eq!(second.len(), 3);
    assert!(
        second
            .iter()
            .all(|run| !first.iter().any(|seen| seen.id == run.id)),
        "a page never repeats a row the caller already has",
    );
}

/// Ordering by what is due is what keeps a quiet Loop from starving behind
/// busy ones: admitting a Run touches its Loop, so a page ordered by recent
/// change is refilled by exactly the Loops that were already served.
#[test]
fn the_scheduler_sees_the_loop_that_has_been_due_longest_first() {
    let store = store_with_conversation();
    for (id, due) in [
        ("loop-recent", NOW - 1_000),
        ("loop-stale", NOW - 600_000),
        ("loop-future", NOW + 600_000),
    ] {
        store
            .create_loop(
                "user-1",
                &NewLoop {
                    id: id.to_string(),
                    organization_id: "org-1".into(),
                    project_id: "repository-1".into(),
                    name: id.into(),
                    objective: "Objective".into(),
                    loop_type: LoopType::Scheduled,
                    schedule: Some(Schedule {
                        local_time: "09:00".into(),
                        weekdays: 127,
                        timezone: "UTC".into(),
                    }),
                    max_run_seconds: 3600,
                    next_due_at_ms: Some(due),
                },
                NOW,
            )
            .unwrap();
    }
    let due: Vec<String> = store
        .due_scheduled_loops("user-1", NOW, 10)
        .unwrap()
        .into_iter()
        .map(|record| record.id)
        .collect();
    assert_eq!(due, vec!["loop-stale", "loop-recent"]);
}

/// Strict ordering is the whole point of one row per target. Resetting a
/// claimed row to pending because newer state arrived would let the pump
/// send the newer payload while the older request is still in flight, and
/// the organization could apply them in either order.
#[test]
fn a_change_during_an_in_flight_publish_waits_rather_than_racing_it() {
    let store = store_with_conversation();
    goal_loop(&store, "loop-1");
    let run = run_of(&store, "loop-1");
    let in_flight = store
        .claim_loop_sync("user-1", "sync-1", NOW)
        .unwrap()
        .expect("there is work to publish");

    // Newer state lands while that request is still out.
    store
        .stop_loop_run("user-1", &run.id, run.version, NOW + 1)
        .unwrap();
    assert!(
        store
            .claim_loop_sync("user-1", "sync-2", NOW + 2)
            .unwrap()
            .is_none_or(|claimed| claimed.target_id != in_flight.target_id),
        "the row a request already owns must not be handed to a second sender",
    );

    // The in-flight request finishes and acknowledges the version it sent.
    store
        .acknowledge_loop_sync(
            in_flight.target,
            &in_flight.target_id,
            in_flight.payload_version,
            NOW + 3,
        )
        .unwrap();
    let next = store
        .claim_loop_sync("user-1", "sync-3", NOW + 4)
        .unwrap()
        .expect("the superseded state is still owed to the organization");
    assert!(next.payload_version > in_flight.payload_version);
}
