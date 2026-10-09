use exec_memory_protocol::{is_compatible, MemoryOp, MemoryResult, MEMORY_PROTOCOL_VERSION};
use serde_json::json;

#[test]
fn retired_agent_outcome_request_is_not_accepted() {
    let request = json!({
        "action": "update_trajectory_outcome",
        "payload": {
            "trajectory_id": "traj_existing",
            "session_id": "session_existing",
            "outcome": "success",
            "summary": "Agent self-rating",
            "authority": { "kind": "bound_project", "project_id": "proj_a" }
        }
    });
    assert!(serde_json::from_value::<MemoryOp>(request).is_err());
}

#[test]
fn retired_agent_outcome_result_is_not_accepted() {
    let result = json!({
        "type": "update_trajectory_outcome",
        "data": { "trajectory_id": "traj_existing" }
    });
    assert!(serde_json::from_value::<MemoryResult>(result).is_err());
}

#[test]
fn protocol_with_agent_outcome_writes_cannot_connect_to_the_reduced_contract() {
    assert!(!is_compatible(11));
    assert!(is_compatible(MEMORY_PROTOCOL_VERSION));
}

#[test]
fn console_trajectory_read_operation_remains_available() {
    let request = json!({
        "action": "get_trajectory",
        "payload": { "trajectory_id": "traj_existing" }
    });
    assert!(matches!(
        serde_json::from_value::<MemoryOp>(request).unwrap(),
        MemoryOp::GetTrajectory { trajectory_id, limit: None, cursor: None } if trajectory_id == "traj_existing"
    ));
}
