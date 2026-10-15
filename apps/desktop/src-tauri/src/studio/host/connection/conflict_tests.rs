//! Owning tests on the ACTUAL Host `Connection`/`Pending`/`RequestTicket` with a real child `node` process
//! speaking the production NDJSON framing. The child and temp root are owned by `host::test_child::Child`
//! (RAII registered before spawn/ready; explicit `finish` awaits the physical exit; Drop retains the temp dir
//! on an unconfirmed exit). Every await that depends on the child is wrapped in a finite timeout.
//!
//! Classification (no test here is a claimed historical RED):
//!  - `console_*`: existing-behavior CONTROLS (Console `ServiceError` JSON identical with or without details).
//!  - `mcp_*`: NEW-seam proofs through `RequestTicket::settle`/`try_settle`/`Settlement.conflict`.
use super::*;
use crate::studio::host::{errors, test_child::Child, LeaseConflict, LeaseScope};

const CASES: &str = r#"
 page:(id)=>fail(id,'busy',{holder:'agent:run-1',scope:{page:'0:1'}}),
 node:(id)=>fail(id,'busy',{holder:'agent:mcp:session-4',scope:{node:'12:3'}}),
 plain:(id)=>fail(id,'busy'),
 badscope:(id)=>fail(id,'busy',{holder:'agent:r',scope:{page:7}}),
 longholder:(id)=>fail(id,'busy',{holder:'agent:'+'a'.repeat(129),scope:{page:'0:1'}}),
 longscope:(id)=>fail(id,'busy',{holder:'agent:r',scope:{page:'p'.repeat(129)}}),
 extra:(id)=>fail(id,'busy',{holder:'agent:r',scope:{page:'0:1'},path:'/etc'}),
 other:(id)=>fail(id,'not_found',{holder:'agent:r',scope:{page:'0:1'}}),
 ok:(id)=>ok(id,{fine:true}),
"#;
const BOUND: Duration = Duration::from_secs(5);

/// Bounded settle: a child that never answers fails the test instead of hanging it.
async fn settled(ticket: &mut RequestTicket) -> requests::Settlement {
    tokio::time::timeout(BOUND, ticket.settle())
        .await
        .expect("the child answered within the bound")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn console_error_json_is_byte_identical_with_and_without_host_details() {
    let child = Child::new(ENGINE, CASES);
    let connection = child.start().await;
    let with_details = connection
        .call(1, "page", json!({}), Duration::from_secs(2))
        .await
        .unwrap_err();
    let without = connection
        .call(2, "plain", json!({}), Duration::from_secs(2))
        .await
        .unwrap_err();
    assert_eq!(with_details, errors::busy());
    assert_eq!(
        serde_json::to_string(&with_details).unwrap(),
        serde_json::to_string(&without).unwrap()
    );
    let wire = serde_json::to_string(&with_details).unwrap();
    assert!(
        !wire.contains("holder")
            && !wire.contains("agent:run-1")
            && !wire.contains("raw host text"),
        "{wire}"
    );
    assert_eq!(
        connection
            .call(3, "ok", json!({}), Duration::from_secs(2))
            .await
            .unwrap(),
        json!({"fine": true})
    );
    child.finish(&connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_page_conflict_is_carried_beside_the_unchanged_canonical_error() {
    let child = Child::new(ENGINE, CASES);
    let connection = child.start().await;
    let mut ticket = connection
        .request(1, "page", json!({}), Duration::from_secs(2))
        .unwrap();
    let settled = settled(&mut ticket).await;
    assert_eq!(settled.result, Err(errors::busy()));
    assert!(settled.confirmed);
    assert_eq!(
        settled.conflict,
        Some(LeaseConflict {
            holder: "agent:run-1".into(),
            scope: LeaseScope::Page("0:1".into())
        })
    );
    assert_eq!(
        connection.pending.count(),
        0,
        "the single correlation is consumed exactly once"
    );
    child.finish(&connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_node_conflict_and_try_settle_agree_with_settle() {
    let child = Child::new(ENGINE, CASES);
    let connection = child.start().await;
    let mut ticket = connection
        .request(1, "node", json!({}), Duration::from_secs(2))
        .unwrap();
    let until = Instant::now() + BOUND;
    let settled = loop {
        if let Some(settled) = ticket.try_settle() {
            break settled;
        }
        assert!(
            Instant::now() < until,
            "the child never answered within the bound"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    };
    assert_eq!(
        settled.conflict.unwrap().to_details(),
        json!({"holder": "agent:mcp:session-4", "scope": {"node": "12:3"}})
    );
    child.finish(&connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_malformed_oversized_extra_and_non_busy_details_are_discarded_not_truncated() {
    let child = Child::new(ENGINE, CASES);
    let connection = child.start().await;
    let mut id = 10;
    for op in [
        "plain",
        "badscope",
        "longholder",
        "longscope",
        "extra",
        "other",
    ] {
        id += 1;
        let mut ticket = connection
            .request(id, op, json!({}), Duration::from_secs(2))
            .unwrap();
        let settled = settled(&mut ticket).await;
        assert!(settled.conflict.is_none(), "{op}");
        let expected = if op == "other" { "not_found" } else { "busy" };
        assert_eq!(settled.result.unwrap_err().code, expected, "{op}");
    }
    child.finish(&connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_success_never_carries_a_conflict_and_a_dropped_ticket_abandons_its_slot() {
    let child = Child::new(ENGINE, CASES);
    let connection = child.start().await;
    let mut ok = connection
        .request(1, "ok", json!({}), Duration::from_secs(2))
        .unwrap();
    let done = settled(&mut ok).await;
    assert!(done.result.is_ok() && done.conflict.is_none());
    drop(
        connection
            .request(2, "page", json!({}), Duration::from_secs(2))
            .unwrap(),
    );
    let error = connection
        .call(3, "plain", json!({}), Duration::from_secs(2))
        .await
        .unwrap_err();
    assert_eq!(error, errors::busy());
    assert_eq!(connection.pending.count(), 0);
    child.finish(&connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_a_failed_connection_admits_no_request_and_leaves_no_correlation() {
    let child = Child::new(ENGINE, CASES);
    let connection = child.start().await;
    // A failed connection refuses new requests (Pending::register checks `alive`), so nothing can leak.
    connection.fail(errors::unavailable());
    assert!(
        connection
            .request(4, "plain", json!({}), Duration::from_secs(2))
            .is_err(),
        "a failed connection admits no request"
    );
    assert_eq!(connection.pending.count(), 0);
    child.finish(&connection).await;
}
