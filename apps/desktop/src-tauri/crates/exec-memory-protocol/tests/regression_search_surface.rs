//! Paid search continuations are no longer part of the private memory protocol.
use exec_memory_protocol::MemoryOp;
use serde_json::json;

#[test]
fn retired_search_continuation_cannot_be_deserialized() {
    let retired = json!({"action":"search_finish","payload":{
        "checkout":null,"state":{},"result":{"Err":{"error":"timeout"}}
    }});
    let result = serde_json::from_value::<MemoryOp>(retired);
    assert!(
        result.is_err(),
        "Retired search continuation is still accepted"
    );
}
