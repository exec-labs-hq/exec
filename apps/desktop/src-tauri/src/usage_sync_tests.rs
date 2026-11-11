//! The drain settles each batch by what the cloud answered, and never destroys usage on a guess.

use std::cell::RefCell;

use super::*;

#[derive(Default)]
struct FakeOutbox {
    batches: RefCell<Vec<Batch>>,
    synced: RefCell<Vec<String>>,
    retired: RefCell<Vec<(String, String)>>,
}

impl FakeOutbox {
    fn with(batches: Vec<Batch>) -> Self {
        let mut batches = batches;
        batches.reverse();
        Self {
            batches: RefCell::new(batches),
            ..Self::default()
        }
    }
}

impl Outbox for FakeOutbox {
    async fn next(&self, _limit: i64) -> Result<Option<Batch>, String> {
        Ok(self.batches.borrow_mut().pop())
    }
    async fn synced(&self, ids: Vec<String>) -> Result<(), String> {
        self.synced.borrow_mut().extend(ids);
        Ok(())
    }
    async fn unsendable(&self, ids: Vec<String>, reason: &str) -> Result<(), String> {
        let mut retired = self.retired.borrow_mut();
        retired.extend(ids.into_iter().map(|id| (id, reason.to_string())));
        Ok(())
    }
}

struct FakeCloud {
    answers: RefCell<Vec<Result<(), String>>>,
    sent_to: RefCell<Vec<Option<String>>>,
}

impl FakeCloud {
    fn answering(mut answers: Vec<Result<(), String>>) -> Self {
        answers.reverse();
        Self {
            answers: RefCell::new(answers),
            sent_to: RefCell::default(),
        }
    }
}

impl Cloud for FakeCloud {
    async fn post(
        &self,
        organization_id: Option<&str>,
        _body: serde_json::Value,
    ) -> Result<(), String> {
        self.sent_to
            .borrow_mut()
            .push(organization_id.map(str::to_string));
        self.answers.borrow_mut().pop().unwrap_or(Ok(()))
    }
}

fn batch(organization: Option<&str>, ids: &[&str]) -> Batch {
    Batch {
        organization_id: organization.map(str::to_string),
        events: ids
            .iter()
            .map(|id| serde_json::json!({ "requestId": id }))
            .collect(),
    }
}

fn run<T>(future: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(future)
}

#[test]
fn each_batch_goes_to_the_organization_that_owned_it_and_is_settled_once_accepted() {
    let outbox = FakeOutbox::with(vec![batch(Some("org-1"), &["a", "b"]), batch(None, &["c"])]);
    let cloud = FakeCloud::answering(vec![]);
    // A short batch ends the drain, so the second batch waits for the next run.
    run(drain_with(&outbox, &cloud)).unwrap();
    assert_eq!(*cloud.sent_to.borrow(), [Some("org-1".to_string())]);
    assert_eq!(*outbox.synced.borrow(), ["a", "b"]);
    run(drain_with(&outbox, &cloud)).unwrap();
    assert_eq!(
        cloud.sent_to.borrow()[1],
        None,
        "old history uses the user route"
    );
    assert_eq!(*outbox.synced.borrow(), ["a", "b", "c"]);
}

#[test]
fn a_transient_failure_keeps_the_usage_and_reports_the_code() {
    let outbox = FakeOutbox::with(vec![batch(Some("org-1"), &["a"])]);
    let cloud = FakeCloud::answering(vec![Err("cloud_unavailable".into())]);
    assert_eq!(
        run(drain_with(&outbox, &cloud)),
        Err("cloud_unavailable".into())
    );
    assert!(outbox.synced.borrow().is_empty() && outbox.retired.borrow().is_empty());
}

#[test]
fn a_proven_permanent_refusal_retires_the_batch_and_the_drain_goes_on() {
    let outbox = FakeOutbox::with(vec![
        batch(Some("gone"), &["a"]),
        batch(Some("org-1"), &["b"]),
    ]);
    let cloud = FakeCloud::answering(vec![Err("organization_membership_required".into())]);
    run(drain_with(&outbox, &cloud)).unwrap();
    assert_eq!(
        *outbox.retired.borrow(),
        [(
            "a".to_string(),
            "organization_membership_required".to_string()
        )]
    );
    assert_eq!(
        *outbox.synced.borrow(),
        ["b"],
        "the next owner is not stuck behind it"
    );
}

#[test]
fn an_empty_outbox_posts_nothing() {
    let outbox = FakeOutbox::with(vec![]);
    let cloud = FakeCloud::answering(vec![]);
    run(drain_with(&outbox, &cloud)).unwrap();
    assert!(cloud.sent_to.borrow().is_empty());
}

#[test]
fn only_a_proven_permanent_refusal_retires_local_usage() {
    // Retiring an event destroys it, so only outcomes the server has proven
    // can never be accepted may retire a batch.
    assert!(is_terminal("organization_membership_required"));
    assert!(is_terminal("invalid_request"));
}

#[test]
fn a_workspace_switch_can_never_destroy_queued_usage() {
    // Usage belongs to the workspace that was active when the work
    // happened, so a batch for a workspace that is not active now is
    // normal. Treating these as terminal is what silently discarded usage.
    for recoverable in [
        "organization_not_found",
        "organization_forbidden",
        "organization_required",
        "cloud_unavailable",
        "usage_unavailable",
        "signed_out",
        "session_refreshing",
        "internal",
    ] {
        assert!(
            !is_terminal(recoverable),
            "{recoverable} must be retried, never retired"
        );
    }
}

#[test]
fn an_account_change_during_cloud_dispatch_preserves_the_original_usage() {
    let outbox = FakeOutbox::with(vec![batch(Some("original-org"), &["bill"])]);
    let cloud = FakeCloud::answering(vec![Err("account_changed".into())]);
    assert_eq!(
        run(drain_with(&outbox, &cloud)),
        Err("account_changed".into())
    );
    assert!(outbox.synced.borrow().is_empty());
    assert!(outbox.retired.borrow().is_empty());
}
