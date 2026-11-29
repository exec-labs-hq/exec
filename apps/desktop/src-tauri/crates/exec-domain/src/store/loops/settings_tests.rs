//! A Loop keeps its agent, plan, and clean-up choices across every save, and a
//! hand pause is recorded as the person's.

use super::*;
use crate::loops::schedule::{Schedule, ScheduleState, ALL_WEEKDAYS};
use crate::loops::settings::{LoopSettings, PauseSource, PlanPolicy};
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);",
        )
        .unwrap();
    store
}

fn schedule() -> Schedule {
    Schedule {
        times: vec!["07:00".into()],
        weekdays: ALL_WEEKDAYS,
        timezone: "UTC".into(),
    }
}

fn agent(harness: &str) -> LoopSettings {
    LoopSettings {
        harness_id: Some(harness.into()),
        model_id: Some("model-a".into()),
        effort: Some("high".into()),
        plan_policy: PlanPolicy::None,
        delete_workspace_on_achieved: false,
        ..LoopSettings::default()
    }
}

fn create(store: &Store, settings: LoopSettings) -> Result<LoopSchedule, String> {
    store.create_loop(&CreateLoop {
        id: "loop-1",
        user_id: "user-1",
        organization_id: "",
        repository_id: "repo-1",
        name: "Nightly",
        goal: "Keep CI green.",
        schedule: &schedule(),
        time_limit_seconds: 3600,
        state: ScheduleState::Enabled,
        settings,
        now_ms: NOW,
    })
}

fn update(
    store: &Store,
    version: i64,
    state: ScheduleState,
    settings: &LoopSettings,
) -> LoopSchedule {
    store
        .update_loop_definition(
            "user-1",
            "loop-1",
            version,
            "Nightly",
            "Keep CI green.",
            &schedule(),
            state,
            3600,
            settings,
            NOW + 1,
        )
        .unwrap()
}

#[test]
fn a_new_loop_without_choices_plans_cleans_up_and_has_no_agent() {
    let store = fixture();
    let created = create(&store, LoopSettings::default()).unwrap();
    assert_eq!(created.settings, LoopSettings::default());
    assert!(
        created.completed_at_ms.is_none() && created.pause.is_none() && created.plan_ref.is_none()
    );
}

#[test]
fn the_agent_plan_and_clean_up_choices_survive_a_save() {
    let store = fixture();
    let created = create(&store, agent("codex")).unwrap();
    assert_eq!(created.settings, agent("codex"));
    let changed = update(
        &store,
        created.version,
        ScheduleState::Enabled,
        &agent("claude_code"),
    );
    assert_eq!(changed.settings, agent("claude_code"));
    let listed = store.loop_schedule_definitions("user-1").unwrap();
    let wire = serde_json::to_value(&listed[0]).unwrap();
    assert_eq!(wire["harnessId"], "claude_code");
    assert_eq!(wire["planPolicy"], "none");
    assert_eq!(wire["deleteWorkspaceOnAchieved"], false);
}

#[test]
fn invalid_settings_create_nothing() {
    let store = fixture();
    let bad = LoopSettings {
        effort: Some("ludicrous".into()),
        ..agent("codex")
    };
    assert_eq!(
        create(&store, bad).unwrap_err(),
        "Loop settings are not valid."
    );
    assert!(store.loop_by_id("user-1", "loop-1").unwrap().is_none());
}

#[test]
fn pausing_by_hand_is_the_persons_pause_and_enabling_clears_it() {
    let store = fixture();
    let created = create(&store, LoopSettings::default()).unwrap();
    let paused = update(
        &store,
        created.version,
        ScheduleState::Paused,
        &LoopSettings::default(),
    );
    assert_eq!(
        paused.pause.as_ref().map(|pause| pause.source),
        Some(PauseSource::User)
    );
    assert!(paused.next_due_at_ms.is_none());
    let resumed = update(
        &store,
        paused.version,
        ScheduleState::Enabled,
        &LoopSettings::default(),
    );
    assert!(resumed.pause.is_none() && resumed.next_due_at_ms.is_some());
}

#[test]
fn saving_a_system_paused_loop_keeps_the_system_reason_until_it_is_enabled() {
    let store = fixture();
    let created = create(&store, LoopSettings::default()).unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE loops SET schedule_state='paused',next_due_at_ms=NULL,pause_source='system',
                 pause_reason='network_unavailable',paused_pursuit_id='p1'",
            [],
        )
        .unwrap();
    let saved = update(
        &store,
        created.version,
        ScheduleState::Paused,
        &LoopSettings::default(),
    );
    let pause = saved.pause.expect("still paused");
    assert_eq!(pause.source, PauseSource::System);
    assert_eq!(pause.reason.as_deref(), Some("network_unavailable"));
    assert_eq!(pause.pursuit_id.as_deref(), Some("p1"));
    let enabled = update(
        &store,
        saved.version,
        ScheduleState::Enabled,
        &LoopSettings::default(),
    );
    assert!(
        enabled.pause.is_none(),
        "the person turning it on clears the pause"
    );
}
