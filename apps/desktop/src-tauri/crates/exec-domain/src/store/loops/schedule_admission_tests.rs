use super::*;
use crate::loops::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::loops::settings::LoopSettings;
use crate::loops::LoopSlug;
use crate::runs::RunPhase;
use crate::store::runs::{RunRecord, RunTrigger};
use crate::store::Store;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "
             INSERT INTO users(id,email,updated_at,last_seen_at)
             VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(
               id,user_id,name,origin,path,base_branch,created_at,updated_at
             ) VALUES('repository-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repository-1','user-1','Thread',10,1,1,'main','/tmp/exec-thread');",
        )
        .unwrap();
    store
}

fn schedule() -> Schedule {
    Schedule {
        times: vec!["09:30".into()],
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    }
}

fn codex() -> LoopSettings {
    LoopSettings {
        harness_id: Some("codex".into()),
        ..LoopSettings::default()
    }
}

fn configured_loop(store: &Store) -> LoopSchedule {
    configured_loop_with(store, codex())
}

fn configured_loop_with(store: &Store, settings: LoopSettings) -> LoopSchedule {
    let slug = LoopSlug::parse("scheduled-reliability").unwrap();
    let loop_record = store
        .create_unscheduled_loop(&CreateUnscheduledLoop {
            id: "loop-1",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repository-1",
            slug: &slug,
            name: "Improve reliability",
            goal: "Make the service resilient.",
            now_ms: 1_700_000_000_000,
        })
        .unwrap();
    store
        .set_loop_schedule(
            "user-1",
            &loop_record.id,
            LoopScheduleUpdate {
                settings,
                expected_version: loop_record.version,
                schedule: &schedule(),
                state: ScheduleState::Enabled,
                time_limit_seconds: 3_600,
                now_ms: 1_700_000_000_000,
            },
        )
        .unwrap()
}

fn admitted_run(outcome: LoopScheduleAdmission) -> RunRecord {
    match outcome {
        LoopScheduleAdmission::Admitted(run) => run,
        _ => panic!("scheduled Loop should have admitted a Run"),
    }
}

#[test]
fn scheduled_admission_creates_one_queued_pursuit_and_job() {
    let store = fixture();
    let loop_record = configured_loop(&store);
    let scheduled_for_ms = loop_record.next_due_at_ms.unwrap();

    let run = admitted_run(
        store
            .admit_loop(
                "user-1",
                &loop_record.loop_id,
                scheduled_for_ms,
                scheduled_for_ms + 1,
            )
            .unwrap(),
    );

    assert_eq!(run.trigger, RunTrigger::Schedule);
    assert_eq!(run.phase, RunPhase::Queued);
    assert!(
        run.thread_id.is_none(),
        "the work tree is made later, by the session start"
    );
    assert_eq!(run.max_run_seconds, 3_600);
    let frozen: (String, i64, String, String) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT pursuit_id,pursuit_deadline_at_ms,start_spec_json,start_spec_sha256 FROM runs WHERE id=?1",
            [&run.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(frozen.0, run.id, "the first Run's id is the pursuit's id");
    assert_eq!(frozen.1, scheduled_for_ms + 1 + 3_600_000);
    assert!(frozen.2.contains(r#""harnessId":"codex""#) && frozen.2.contains(r#""mode":"new""#));
    assert!(
        frozen.2.contains("Improve reliability - "),
        "the work tree is titled by Loop and time"
    );
    assert_eq!(frozen.3.len(), 64);
    let persisted: (String, i64, i64, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state,attempt,fence,not_before_ms FROM run_jobs WHERE run_id=?1",
            [&run.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(persisted, ("queued".into(), 0, 0, scheduled_for_ms + 1));
    let schedule = store
        .loop_schedule("user-1", &loop_record.loop_id)
        .unwrap()
        .unwrap();
    assert_eq!(schedule.schedule_cursor_ms, Some(scheduled_for_ms));
    assert!(schedule.next_due_at_ms.unwrap() > scheduled_for_ms);
}

#[test]
fn duplicate_activation_returns_the_existing_run_when_the_clock_moves_back() {
    let store = fixture();
    let loop_record = configured_loop(&store);
    let scheduled_for_ms = loop_record.next_due_at_ms.unwrap();
    let first = admitted_run(
        store
            .admit_loop(
                "user-1",
                &loop_record.loop_id,
                scheduled_for_ms,
                scheduled_for_ms + 1,
            )
            .unwrap(),
    );

    let repeated = store
        .admit_loop(
            "user-1",
            &loop_record.loop_id,
            scheduled_for_ms,
            scheduled_for_ms - 3_600_000,
        )
        .unwrap();
    let existing = match repeated {
        LoopScheduleAdmission::Existing(run) => run,
        _ => panic!("the same occurrence must be idempotent"),
    };

    assert_eq!(existing.id, first.id);
    let counts: (i64, i64) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM runs WHERE loop_id='loop-1'),
               (SELECT COUNT(*) FROM loop_schedule_decisions WHERE loop_id='loop-1')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(counts, (1, 1));
}

#[test]
fn a_loop_with_no_agent_is_skipped_without_a_run() {
    let store = fixture();
    let loop_record = configured_loop_with(&store, LoopSettings::default());
    let scheduled_for_ms = loop_record.next_due_at_ms.unwrap();
    let outcome = store
        .admit_loop(
            "user-1",
            &loop_record.loop_id,
            scheduled_for_ms,
            scheduled_for_ms + 1,
        )
        .unwrap();

    assert_eq!(
        outcome,
        LoopScheduleAdmission::Skipped(LoopScheduleSkipReason::AgentNotChosen)
    );
    let facts: (i64, String, String) = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM runs WHERE loop_id='loop-1'),
               (SELECT decision FROM loop_schedule_decisions WHERE loop_id='loop-1'),
               (SELECT reason_code FROM loop_schedule_decisions WHERE loop_id='loop-1')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(facts, (0, "skipped".into(), "agent_not_chosen".into()));
}

#[test]
fn skipped_schedule_decisions_are_retained_with_a_fixed_bound() {
    const DAY_MS: i64 = 24 * 60 * 60 * 1_000;

    let store = fixture();
    let loop_record = configured_loop_with(&store, LoopSettings::default());
    let first_occurrence = loop_record.next_due_at_ms.unwrap();
    for offset in 0..=50 {
        let occurrence = first_occurrence + (offset * DAY_MS);
        assert_eq!(
            store
                .admit_loop("user-1", &loop_record.loop_id, occurrence, occurrence + 1)
                .unwrap(),
            LoopScheduleAdmission::Skipped(LoopScheduleSkipReason::AgentNotChosen)
        );
    }

    let count: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM loop_schedule_decisions WHERE loop_id='loop-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 50);
}
