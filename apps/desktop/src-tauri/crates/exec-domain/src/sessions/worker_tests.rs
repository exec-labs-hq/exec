//! The session worker against a fake world: the happy path and a crash at each effect.

use std::panic::{catch_unwind, AssertUnwindSafe};

use super::effects::{PromptState, WorktreeCheck};
use super::fake_effects::FakeEffects;
use super::spec::Workspace;
use super::worker::StartOutcome;
use super::worker_fixtures::*;
use crate::store::sessions::{StartState, START_LEASE_MS};

#[test]
fn a_new_workspace_start_walks_every_state_in_order_and_ends_prompted() {
    let store = store();
    accept(&store, KEY, &spec(new_workspace(), true));
    let effects = FakeEffects::new(store.clone(), NOW);
    assert_eq!(run(&store, &effects, NOW), StartOutcome::Prompted);
    assert_eq!(
        effects.calls(),
        [
            "requirements",
            "resolve_base",
            "plan_worktree",
            "verify_worktree",
            "create_worktree",
            "scaffold",
            "record_thread",
            "spawn_session",
            "send_prompt",
        ]
    );
    let done = row(&store);
    assert_eq!(done.state, StartState::Prompted);
    assert_eq!(
        done.base_sha.as_deref(),
        Some("abc123"),
        "the base commit is recorded before any Git effect"
    );
    assert_eq!(done.branch_name.as_deref(), Some(done.thread_id.as_str()));
    let spawn = effects.spawned_with.lock().unwrap()[0].clone();
    assert_eq!(spawn.conversation_id, done.conversation_id);
    assert_eq!(spawn.planning_request.as_deref(), Some("Keep CI green."));
    assert_eq!(
        (
            spawn.harness_id.as_str(),
            spawn.model_id.as_deref(),
            spawn.effort.as_deref()
        ),
        ("codex", Some("gpt"), Some("high"))
    );
    let token = effects.token_for(&spawn.conversation_id);
    let scope = store
        .verify_conversation_capability(&token, NOW)
        .unwrap()
        .unwrap();
    assert_eq!(
        (
            scope.conversation_id.as_str(),
            scope.run_id.as_deref(),
            scope.thread_id.as_str()
        ),
        (
            done.conversation_id.as_str(),
            Some("run-1"),
            done.thread_id.as_str()
        )
    );
}

#[test]
fn an_existing_workspace_start_makes_no_work_tree() {
    let store = store();
    accept(
        &store,
        KEY,
        &spec(
            Workspace::Existing {
                thread_id: "l0123456789a".into(),
            },
            false,
        ),
    );
    let effects = FakeEffects::new(store.clone(), NOW);
    assert_eq!(run(&store, &effects, NOW), StartOutcome::Prompted);
    assert_eq!(
        effects.calls(),
        [
            "requirements",
            "existing_workspace",
            "spawn_session",
            "send_prompt"
        ]
    );
    assert!(effects.spawned_with.lock().unwrap()[0]
        .planning_request
        .is_none());
}

#[test]
fn crash_after_git_worktree_add_recovers_without_adding_it_twice() {
    let store = store();
    accept(&store, KEY, &spec(new_workspace(), false));
    let first = FakeEffects::new(store.clone(), NOW);
    first.on_effect(|name| assert_ne!(name, "scaffold", "the process dies here"));
    let crashed = catch_unwind(AssertUnwindSafe(|| run(&store, &first, NOW)));
    assert!(crashed.is_err());
    assert_eq!(
        row(&store).state,
        StartState::WorkspaceReserved,
        "the intent was committed before the effect"
    );
    let second = FakeEffects::new(store.clone(), NOW + START_LEASE_MS + 1);
    *second.worktree.lock().unwrap() = WorktreeCheck::Adopt;
    assert_eq!(
        run(&store, &second, NOW + START_LEASE_MS + 1),
        StartOutcome::Prompted
    );
    assert_eq!(
        first.count("create_worktree") + second.count("create_worktree"),
        1
    );
    assert_eq!(
        second.count("resolve_base"),
        0,
        "the recorded base commit is reused"
    );
}

#[test]
fn an_uncertain_worktree_is_preserved_untouched() {
    let store = store();
    accept(&store, KEY, &spec(new_workspace(), false));
    let effects = FakeEffects::new(store.clone(), NOW);
    *effects.worktree.lock().unwrap() = WorktreeCheck::Preserve;
    assert_eq!(
        run(&store, &effects, NOW),
        StartOutcome::Failed("workspace_needs_review".into())
    );
    assert_eq!(
        effects.count("create_worktree") + effects.count("scaffold"),
        0
    );
    assert_eq!(effects.count("spawn_session"), 0);
}

#[test]
fn a_crash_after_the_spawn_keeps_the_session_and_its_secret() {
    let store = store();
    accept(&store, KEY, &spec(new_workspace(), false));
    let first = FakeEffects::new(store.clone(), NOW);
    first.on_effect(|name| {
        assert_ne!(
            name, "send_prompt",
            "the process dies before the first message"
        )
    });
    let _ = catch_unwind(AssertUnwindSafe(|| run(&store, &first, NOW)));
    assert_eq!(row(&store).state, StartState::PromptSending);
    let token = first.token_for(&row(&store).conversation_id);
    let later = NOW + START_LEASE_MS + 1;
    let second = FakeEffects::new(store.clone(), later);
    *second.conversations.lock().unwrap() = first.conversations.lock().unwrap().clone();
    assert_eq!(run(&store, &second, later), StartOutcome::Prompted);
    assert_eq!(
        second.count("spawn_session"),
        0,
        "the session is not spawned twice"
    );
    assert!(
        store
            .verify_conversation_capability(&token, later)
            .unwrap()
            .is_some(),
        "the process keeps its secret"
    );
    assert_eq!(second.count("send_prompt"), 1);
}

#[test]
fn the_first_message_is_sent_only_when_the_conversation_proves_nothing_was() {
    for (state, sends, outcome) in [
        (PromptState::NotSent, 1, StartOutcome::Prompted),
        (PromptState::Delivered, 0, StartOutcome::Prompted),
        (
            PromptState::Uncertain,
            0,
            StartOutcome::Failed("prompt_uncertain".into()),
        ),
    ] {
        let store = store();
        accept(&store, KEY, &spec(new_workspace(), false));
        let effects = FakeEffects::new(store.clone(), NOW);
        *effects.prompt.lock().unwrap() = state;
        assert_eq!(run(&store, &effects, NOW), outcome, "{state:?}");
        assert_eq!(effects.count("send_prompt"), sends, "{state:?}");
    }
}
