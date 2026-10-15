use super::support::*;
#[test]
fn issue_needs_the_live_reservation_stores_only_a_digest_and_returns_the_secret_once() {
    let w = world();
    assert!(
        w.grants.issue(request("s1", "p1")).is_err(),
        "no reserved slot"
    );
    let secret = w.grants.issue(reserve(&w, "s1", "p1")).unwrap();
    assert!(
        secret.len() == 43
            && secret
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    );
    assert!(!format!("{:?}", w.grants).contains(&secret));
    assert!(
        w.grants.issue(request("s1", "p1")).is_err(),
        "one grant per session"
    );
}

#[test]
fn an_unbound_registry_and_a_dropped_runtime_fail_closed() {
    let clock = Arc::new(Clk {
        now: AtomicI64::new(0),
        on_read: Mutex::new(None),
    });
    let unbound = CanvasGrants::new(account(), clock);
    assert!(unbound.issue(request("s1", "p1")).is_err() && unbound.verify_canvas("x").is_none());
    let w = world();
    let secret = w.grants.issue(reserve(&w, "s1", "p1")).unwrap();
    let World {
        grants, runtime, ..
    } = w;
    let weak: Weak<HarnessHostRuntime> = Arc::downgrade(&runtime);
    drop(runtime);
    assert!(weak.upgrade().is_none());
    assert!(
        grants.verify_canvas(&secret).is_none(),
        "Weak runtime dead: verification fails closed"
    );
}

#[test]
fn a_verified_scope_equals_the_issued_binding_and_every_altered_field_is_refused() {
    let w = world();
    let secret = w.grants.issue(reserve(&w, "s1", "p1")).unwrap();
    let scope = w.grants.verify_canvas(&secret).expect("verifies");
    assert_eq!(
        (
            scope.user_id.as_str(),
            scope.account_epoch,
            scope.thread_id.as_str(),
            scope.project_id.as_str(),
            scope.run_id.as_str(),
            scope.harness_session_id.as_str()
        ),
        ("user-1", 7, "thread-1", "p1", "run-1", "s1")
    );
    assert!(w.grants.still_valid_canvas(&scope));
    let edits: [fn(&mut CanvasScope); 6] = [
        |s| s.user_id = "user-2".into(),
        |s| s.account_epoch = 8,
        |s| s.thread_id = "t2".into(),
        |s| s.project_id = "p2".into(),
        |s| s.run_id = "r2".into(),
        |s| s.capability_id = "ffffffffffffffff".into(),
    ];
    for edit in edits {
        let mut altered = scope.clone();
        edit(&mut altered);
        assert!(!w.grants.still_valid_canvas(&altered));
    }
    assert!(
        w.grants.verify_canvas("guess").is_none()
            && w.grants.verify_canvas(&format!("{secret}x")).is_none()
    );
}

#[test]
fn sixteen_grants_fit_and_the_seventeenth_refuses_without_evicting_a_live_one() {
    let w = world();
    let secrets: Vec<String> = (0..16)
        .map(|i| {
            w.grants
                .issue(reserve(&w, &format!("s{i}"), &format!("p{i}")))
                .unwrap()
        })
        .collect();
    assert!(w.grants.issue(reserve(&w, "s16", "p16")).is_err());
    assert!(secrets.iter().all(|s| w.grants.verify_canvas(s).is_some()));
}

#[test]
fn runtime_invalidation_denies_the_scope_before_any_revoke_runs() {
    let w = world();
    let secret = w.grants.issue(reserve(&w, "s1", "p1")).unwrap();
    let scope = w.grants.verify_canvas(&secret).unwrap();
    assert!(w.runtime.canvas_session_is_admitted(&request("s1", "p1")));
    w.runtime.scoped_sessions.lock().unwrap().remove("s1");
    assert!(!w.grants.still_valid_canvas(&scope) && w.grants.verify_canvas(&secret).is_none());
}

#[test]
fn effect_ready_is_false_for_a_starting_slot_even_though_hub_admission_accepts_it() {
    let w = world();
    let secret = w.grants.issue(reserve(&w, "s1", "p1")).unwrap();
    let scope = w.grants.verify_canvas(&secret).unwrap();
    assert!(
        w.grants.still_valid_canvas(&scope),
        "initialize and tools/list use hub admission"
    );
    assert!(
        !w.grants.effect_ready(&scope),
        "no native effect while Starting"
    );
    let mut altered = scope.clone();
    altered.run_id = "run-2".into();
    assert!(
        !w.grants.effect_ready(&altered),
        "effect_ready compares every scope field first"
    );
}

#[test]
fn account_change_or_sign_out_denies_at_the_effect_boundary() {
    let w = world();
    let secret = w.grants.issue(reserve(&w, "s1", "p1")).unwrap();
    let scope = w.grants.verify_canvas(&secret).unwrap();
    w.account.epoch.store(8, Ordering::SeqCst);
    assert!(!w.grants.still_valid_canvas(&scope));
    w.account.epoch.store(7, Ordering::SeqCst);
    w.account.signed_in.store(false, Ordering::SeqCst);
    assert!(!w.grants.still_valid_canvas(&scope) && w.grants.verify_canvas(&secret).is_none());
}
