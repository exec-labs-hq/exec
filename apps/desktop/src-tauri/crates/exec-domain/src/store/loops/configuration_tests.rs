//! Definition editor contract, including manual Loops.
use super::pause_fixtures::{fixture, NOW};

#[test]
fn a_manual_loop_is_visible_and_keeps_its_execution_settings() {
    let store = fixture(None, None);
    let rows = store.loop_schedule_definitions("user-1").unwrap();
    assert_eq!(rows.len(), 1, "manual Loops belong in the same list");
    assert_eq!(rows[0].loop_id, "loop-1");
}

#[test]
fn an_editor_update_without_settings_keeps_the_chosen_agent_and_cleanup() {
    let store = fixture(None, None);
    store.lock_connection().unwrap().execute_batch("UPDATE loops SET harness_id='codex',model_id='chosen',effort='high',plan_policy='none',delete_workspace_on_achieved=0;").unwrap();
    store
        .save_loop_definition(&super::SaveDefinition {
            user_id: "user-1",
            loop_id: "loop-1",
            repository_id: None,
            expected_version: Some(1),
            name: "CI",
            goal: "CI stays green",
            schedule: None,
            state: crate::loops::schedule::ScheduleState::Enabled,
            time_limit_seconds: 7200,
            settings: None,
            plan_ref: None,
            now_ms: NOW,
        })
        .unwrap();
    let definition = store.loop_schedule_definitions("user-1").unwrap().remove(0);
    assert_eq!(definition.settings.harness_id.as_deref(), Some("codex"));
    assert_eq!(definition.settings.model_id.as_deref(), Some("chosen"));
    assert_eq!(definition.settings.effort.as_deref(), Some("high"));
    assert!(!definition.settings.delete_workspace_on_achieved);
    assert!(definition.schedule.is_none());
    assert_eq!(definition.version, 2);
}
