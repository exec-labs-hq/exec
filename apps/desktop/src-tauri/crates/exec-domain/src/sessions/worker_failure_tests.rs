//! Every way a start fails or is interrupted: the taxonomy, deadlines, stops, and lost leases.

use super::fake_effects::FakeEffects;
use super::worker::{run_start, CancelToken, StartOutcome};
use super::worker_fixtures::*;
use crate::loops::failure::PauseCode;
use crate::store::sessions::{StartState, START_LEASE_MS};

#[test]
fn every_failure_keeps_its_taxonomy_code_and_its_detail() {
    for (at, code) in [
        ("requirements", PauseCode::AgentUnavailable),
        ("resolve_base", PauseCode::NetworkUnavailable),
        ("create_worktree", PauseCode::WorkspaceUnavailable),
        ("spawn_session", PauseCode::AgentSpawnFailed),
        ("send_prompt", PauseCode::PromptUncertain),
    ] {
        let store = store();
        accept(&store, KEY, &spec(new_workspace(), false));
        let effects = FakeEffects::new(store.clone(), NOW);
        effects.fail(at, code, "the observed error");
        assert_eq!(
            run(&store, &effects, NOW),
            StartOutcome::Failed(code.as_str().into()),
            "{at}"
        );
        let failed = row(&store);
        assert_eq!(
            (
                failed.state,
                failed.reason_code.as_deref(),
                failed.reason_detail.as_deref()
            ),
            (
                StartState::Failed,
                Some(code.as_str()),
                Some("the observed error")
            )
        );
        assert_eq!(
            effects.count("send_prompt") > 0,
            at == "send_prompt",
            "nothing runs after a failure ({at})"
        );
    }
}

#[test]
fn a_start_that_begins_after_its_deadline_fails_instead_of_working() {
    let store = store();
    accept(&store, KEY, &spec(new_workspace(), false));
    let effects = FakeEffects::new(store.clone(), NOW + 3_600_001);
    assert_eq!(
        run(&store, &effects, NOW + 3_600_001),
        StartOutcome::Failed("time_limit".into())
    );
    assert!(effects.calls().is_empty());
}

#[test]
fn a_stop_during_the_spawn_fences_the_prompt_and_the_stop_lane_closes_what_was_made() {
    let store = store();
    accept(&store, KEY, &spec(new_workspace(), false));
    let effects = FakeEffects::new(store.clone(), NOW);
    let stopper = store.clone();
    effects.on_effect(move |name| {
        if name == "spawn_session" {
            stopper
                .request_stop(
                    "user-1",
                    crate::store::sessions::StopTarget::Request(KEY),
                    NOW + 1,
                )
                .unwrap();
        }
    });
    assert_eq!(run(&store, &effects, NOW), StartOutcome::Fenced);
    assert_eq!(
        effects.count("send_prompt"),
        0,
        "no prompt begins after a stop"
    );
    assert_eq!(row(&store).state, StartState::Failed);
    assert_eq!(row(&store).reason_code.as_deref(), Some("cancelled"));
}

#[test]
fn a_lost_lease_stops_the_worker_before_its_next_effect() {
    let store = store();
    accept(&store, KEY, &spec(new_workspace(), false));
    let effects = FakeEffects::new(store.clone(), NOW);
    let thief = store.clone();
    effects.on_effect(move |name| {
        if name == "plan_worktree" {
            // The lease expired and another worker claimed the request.
            thief
                .claim_next_start(NOW + START_LEASE_MS + 1)
                .unwrap()
                .unwrap();
        }
    });
    assert_eq!(run(&store, &effects, NOW), StartOutcome::Fenced);
    assert_eq!(
        effects.count("create_worktree") + effects.count("spawn_session"),
        0
    );
}

#[test]
fn a_cancelled_token_begins_nothing() {
    let store = store();
    accept(&store, KEY, &spec(new_workspace(), false));
    let (request, epoch) = store.claim_next_start(NOW).unwrap().unwrap();
    let cancel = CancelToken::default();
    cancel.cancel();
    let effects = FakeEffects::new(store.clone(), NOW);
    assert_eq!(
        run_start(&store, &effects, request, epoch, &cancel),
        StartOutcome::Fenced
    );
    assert!(effects.calls().is_empty());
}
