//! Regression coverage for the memory query socket request boundary.

mod support;

use exec_memory_protocol::frames::{read_frame, write_frame};
use exec_memory_protocol::{MemoryOp, MemoryRequest, MemoryResponse};
use tokio::net::UnixStream;

use support::memory_fixture::MemoryTestFixture;

#[tokio::test(flavor = "multi_thread")]
async fn query_socket_rejects_an_incompatible_memory_protocol_version() {
    let fixture = MemoryTestFixture::setup().await;
    let mut stream = UnixStream::connect(fixture.manager.query_socket())
        .await
        .expect("connect to memory query socket");
    let request = MemoryRequest {
        version: 0,
        request_id: "incompatible-version".into(),
        deadline_ms: 1_000,
        op: MemoryOp::Health,
    };
    let request = serde_json::to_vec(&request).expect("serialize request");
    write_frame(&mut stream, &request)
        .await
        .expect("write request");
    let response: MemoryResponse =
        serde_json::from_slice(&read_frame(&mut stream).await.expect("read response"))
            .expect("parse response");

    assert!(matches!(
        response.result,
        Err(exec_memory_protocol::MemoryProtocolError::IncompatibleVersion(_))
    ));
    fixture.shutdown_signal.trigger();
}
