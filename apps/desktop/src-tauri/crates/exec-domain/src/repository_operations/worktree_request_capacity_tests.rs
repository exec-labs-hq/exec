use super::{reserve_slot_in, stable_thread_id, Entry, Key};
use std::collections::HashMap;

#[test]
fn worktree_request_identity_requires_one_canonical_uuid_form() {
    let canonical = "ad735498-7652-4fee-862b-153986e54d26";
    assert!(stable_thread_id("user", canonical).is_ok());
    for alternate in [
        canonical.to_uppercase(),
        canonical.replace('-', ""),
        format!("{{{canonical}}}"),
        format!("urn:uuid:{canonical}"),
    ] {
        let error = stable_thread_id("user", &alternate)
            .expect_err("alternate UUID spelling must fail before reserving a request");
        assert_eq!(error.code, "invalid_request");
        assert!(!error.retryable);
    }
}

#[test]
fn unfinished_worktree_requests_have_one_finite_machine_bound_across_accounts() {
    let mut map = HashMap::<Key, Entry>::new();
    for index in 0..64 {
        let key = (format!("account-{index}"), format!("request-{index}"));
        assert!(reserve_slot_in(&mut map, &key, "repo", "Work")
            .unwrap()
            .is_none());
    }
    let key = ("another-account".to_string(), "next".to_string());
    let refusal = reserve_slot_in(&mut map, &key, "repo", "Work")
        .expect_err("the machine bound must apply even when accounts differ");
    assert_eq!(refusal.code, "worktree_requests_busy");
    assert!(refusal.retryable);
    assert_eq!(map.len(), 64);
    map.remove(&("account-0".to_string(), "request-0".to_string()));
    assert!(reserve_slot_in(&mut map, &key, "repo", "Work")
        .unwrap()
        .is_none());
}
