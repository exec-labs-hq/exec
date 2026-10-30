use super::support::*;
#[test]
fn expiry_uses_the_injected_clock_is_rechecked_in_the_final_step_and_expired_entries_are_reclaimed()
{
    let w = world_with(Some(100));
    let secrets: Vec<String> = (0..16)
        .map(|i| {
            w.grants
                .issue(reserve(&w, &format!("s{i}"), &format!("p{i}")))
                .unwrap()
        })
        .collect();
    w.clock.now.store(1_099, Ordering::SeqCst);
    assert!(w.grants.verify_canvas(&secrets[0]).is_some());
    w.clock.now.store(1_100, Ordering::SeqCst);
    assert!(
        w.grants.verify_canvas(&secrets[0]).is_none(),
        "expired at the boundary"
    );
    assert!(
        w.grants.issue(reserve(&w, "s-new", "p-new")).is_ok(),
        "expired entries are reclaimed"
    );
    let w = world_with(Some(100));
    let secret = w.grants.issue(reserve(&w, "s1", "p1")).unwrap();
    let clock = w.clock.clone();
    *w.account.on_require.lock().unwrap() =
        Some(Box::new(move || clock.now.store(5_000, Ordering::SeqCst)));
    assert!(
        w.grants.verify_canvas(&secret).is_none(),
        "expiry DURING the account call is still refused"
    );
}

#[test]
fn a_revocation_during_the_authority_reads_leaves_no_stale_grant_and_no_registry_lock_is_held_across_them(
) {
    let w = world();
    let secret = w.grants.issue(reserve(&w, "s1", "p1")).unwrap();
    let grants = w.grants.clone();
    *w.account.on_require.lock().unwrap() = Some(Box::new(move || grants.revoke_session("s1")));
    assert!(
        w.grants.verify_canvas(&secret).is_none(),
        "the exact entry vanished before the relock"
    );
    *w.account.on_require.lock().unwrap() = None;
    assert!(
        w.grants.verify_canvas(&secret).is_none(),
        "and it stays gone"
    );
    let w = world();
    let secret = w.grants.issue(reserve(&w, "s2", "p2")).unwrap();
    let grants = w.grants.clone();
    *w.clock.on_read.lock().unwrap() = Some(Box::new(move || grants.revoke_session("s2")));
    assert!(
        w.grants.verify_canvas(&secret).is_none(),
        "the clock is also read with no registry lock held"
    );
}

#[test]
fn issue_removes_an_entry_inserted_after_a_racing_invalidation() {
    let w = world();
    let granted = reserve(&w, "s1", "p1");
    let runtime = w.runtime.clone();
    let calls = std::sync::atomic::AtomicUsize::new(0);
    // issue reads the account twice (before the runtime query, then in the post-insert recheck).
    // The slot disappears on the SECOND read: after the entry exists, before the final relock.
    *w.account.on_require.lock().unwrap() = Some(Box::new(move || {
        if calls.fetch_add(1, Ordering::SeqCst) == 1 {
            runtime.scoped_sessions.lock().unwrap().remove("s1");
        }
    }));
    assert!(
        w.grants.issue(granted).is_err(),
        "the post-insert recheck removes the entry that raced the invalidation"
    );
    *w.account.on_require.lock().unwrap() = None;
    assert!(w.grants.verify_canvas("anything").is_none());
}

#[test]
fn the_composed_authority_routes_conversation_to_the_store_and_canvas_to_the_registry() {
    use crate::mcp::ComposedAuthority;
    use exec_mcp_hub::{ConversationScope, OrchestrationAccess};
    struct Store;
    impl CapabilityAuthority for Store {
        fn permits_loop_run(&self, _scope: &ConversationScope) -> bool {
            false
        }

        fn verify(&self, token: &str) -> Option<ConversationScope> {
            (token == "conversation").then(|| ConversationScope {
                user_id: "user-1".into(),
                thread_id: "t".into(),
                conversation_id: "c".into(),
                run_id: None,
                orchestration: OrchestrationAccess::None,
                capability_id: "k".into(),
            })
        }
        fn still_valid(&self, _: &ConversationScope) -> bool {
            true
        }
    }
    let w = world();
    let secret = w.grants.issue(reserve(&w, "s1", "p1")).unwrap();
    let composed = ComposedAuthority::new(Arc::new(Store), w.grants.clone());
    let scope = composed
        .verify("conversation")
        .expect("conversation tokens stay with the store");
    assert!(composed.still_valid(&scope));
    assert!(
        composed.verify_canvas("conversation").is_none(),
        "a conversation token is not a Canvas token"
    );
    let canvas = composed
        .verify_canvas(&secret)
        .expect("Canvas tokens are answered by the registry");
    assert!(composed.still_valid_canvas(&canvas));
    composed.session_ended_canvas(&canvas);
    assert!(
        composed.verify_canvas(&secret).is_none(),
        "session end revokes"
    );
    assert!(
        w.grants.verify(&secret).is_none() && !w.grants.still_valid(&scope),
        "the registry never serves conversations"
    );
}
