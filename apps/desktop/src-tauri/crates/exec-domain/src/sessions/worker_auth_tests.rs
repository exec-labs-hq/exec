use super::fake_effects::FakeEffects;
use super::worker::StartOutcome;
use super::worker_fixtures::*;
use std::sync::Arc;

#[test]
fn signing_out_before_a_claim_prevents_every_machine_effect() {
    let store = store();
    accept(&store, KEY, &spec(new_workspace(), false));
    let effects = FakeEffects::new(store.clone(), NOW);
    *effects.account.lock().unwrap() = None;
    assert!(matches!(
        run(&store, &effects, NOW),
        StartOutcome::Failed(_)
    ));
    assert!(effects.calls().is_empty());
}

#[test]
fn an_account_epoch_change_after_git_prevents_scaffolding_and_spawn() {
    let store = store();
    accept(&store, KEY, &spec(new_workspace(), false));
    let effects = Arc::new(FakeEffects::new(store.clone(), NOW));
    let weak = Arc::downgrade(&effects);
    effects.on_effect(move |name| {
        if name == "create_worktree" {
            weak.upgrade()
                .unwrap()
                .account
                .lock()
                .unwrap()
                .as_mut()
                .unwrap()
                .epoch += 1;
        }
    });
    assert!(matches!(
        run(&store, &effects, NOW),
        StartOutcome::Failed(_)
    ));
    assert_eq!(effects.count("create_worktree"), 1);
    assert_eq!(effects.count("scaffold"), 0);
    assert_eq!(effects.count("spawn_session"), 0);
}
