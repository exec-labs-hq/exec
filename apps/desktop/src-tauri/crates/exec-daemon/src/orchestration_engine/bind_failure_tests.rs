//! A failed initial prompt must leave an actionable, durable conversation record.

use super::super::tests::{item, setup, NOW};
use exec_domain::orchestration::service::DelegateRequest;

#[test]
fn failed_initial_prompt_leaves_an_error_without_claiming_user_authorship() {
    let h = setup();
    let out = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("child", "Research")],
                window: None,
            },
            NOW,
        )
        .unwrap();
    let attempt = super::super::launch::list_admitting_attempts(&h.store)
        .unwrap()
        .remove(0);
    *h.managed.fail_next_prompt.lock().unwrap() = 1;
    h.engine.tick(NOW + 1).unwrap();
    h.engine.tick(NOW + 2).unwrap();
    let cid = h.managed.created.lock().unwrap()[0].conversation_id.clone();
    let error = super::super::executor_select::ExecutorError::provider_outage(
        "prompt_failed",
        "Authorization: Bearer private-test-credential",
    );
    super::failure::record(&h.service, &attempt, &cid, &error, NOW + 3).unwrap();

    let connection = h.store.lock_connection().unwrap();
    let (state, count): (String, i64) = connection.query_row(
        "SELECT w.state, (SELECT COUNT(*) FROM conversation_items i WHERE i.conversation_id = a.child_conversation_id AND i.kind = 'error')
         FROM orchestration_workers w JOIN orchestration_worker_attempts a ON a.worker_id = w.id WHERE w.id = ?1",
        [&out.receipts[0].worker_id], |r| Ok((r.get(0)?, r.get(1)?)),
    ).unwrap();
    assert_eq!(state, "failed");
    assert_eq!(
        count, 1,
        "an empty failed transcript loses the startup failure"
    );
    let (source, origin, payload): (String, String, String) = connection.query_row(
        "SELECT source,content_origin,payload_json FROM conversation_items WHERE kind = 'error'",
        [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    ).unwrap();
    assert_eq!(source, "host");
    assert_eq!(origin, "system_generated");
    assert!(!payload.contains("private-test-credential"));
    let payload: serde_json::Value = serde_json::from_str(&payload).unwrap();
    assert_eq!(payload["failure"]["code"], "prompt_failed");
    assert!(payload["failure"]["message"]
        .as_str()
        .unwrap()
        .contains("Retry"));
    assert_eq!(
        payload["orchestration"]["workerId"],
        out.receipts[0].worker_id
    );
}
