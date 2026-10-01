//! MCP mutations must respect the project bound to their hub session.

mod support;

use exec_mcp_hub::Provider;
use exec_mcp_protocol::tool::ErrorCode;
use exec_memory_protocol::{MemoryOp, MemoryResult};
use serde_json::json;
use support::memory_fixture::{make_call, MemoryTestFixture};

#[tokio::test(flavor = "multi_thread")]
async fn feedback_cannot_mutate_another_projects_memory() {
    let fixture = MemoryTestFixture::setup().await;
    let outcome = fixture.provider.call(make_call(
        "session_a",
        "memory_feedback",
        json!({ "memory_id": fixture.proj_b_id, "rating": "helpful" }),
    ));

    assert_eq!(
        outcome.unwrap_err().code,
        ErrorCode::NotAllowed,
        "cross-project feedback must be denied"
    );
    let detail = fixture
        .manager
        .query(MemoryOp::GetMemory {
            memory_id: fixture.proj_b_id.clone(),
            project_id: Some("proj_b".into()),
        })
        .await
        .unwrap();
    let MemoryResult::GetMemory(detail) = detail else {
        panic!("expected memory detail");
    };
    assert_eq!(detail.memory.helpful_count, 0);
    fixture.shutdown_signal.trigger();
}

#[tokio::test(flavor = "multi_thread")]
async fn outcome_cannot_target_another_project_by_id_or_session() {
    let fixture = MemoryTestFixture::setup().await;
    for arguments in [
        json!({ "trajectory_id": fixture.traj_b_id, "outcome": "failure" }),
        json!({ "outcome": "failure" }),
    ] {
        let outcome =
            fixture
                .provider
                .call(make_call("session_a", "trajectory_outcome", arguments));
        assert_eq!(
            outcome.unwrap_err().code,
            ErrorCode::NotAllowed,
            "cross-project outcome must be denied"
        );
    }
    let detail = fixture
        .manager
        .query(MemoryOp::GetTrajectory {
            trajectory_id: fixture.traj_b_id.clone(),
        })
        .await
        .unwrap();
    let MemoryResult::GetTrajectory(detail) = detail else {
        panic!("expected trajectory detail");
    };
    assert_eq!(detail.trajectory.outcome, "unknown");
    fixture.shutdown_signal.trigger();
}
