use exec_memory_protocol::{ChatProcessing, ChatProcessingState, TrajectoryRecord};

fn trajectory(extra: serde_json::Value) -> serde_json::Value {
    let mut base = serde_json::json!({
        "id": "t", "harness_id": "pi", "native_session_id": "native", "project_id": null,
        "started_at": 1, "ended_at": null, "outcome": "unknown", "coverage": "complete",
        "title": "Chat", "visible_event_count": 0, "scan_points": null,
        "judgement": null, "judged_at": null
    });
    base.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    base
}

#[test]
fn trajectories_without_processing_still_decode_and_omit_it_again() {
    let legacy = trajectory(serde_json::json!({}));
    let record: TrajectoryRecord = serde_json::from_value(legacy.clone()).unwrap();
    assert!(record.processing.is_none());
    let encoded = serde_json::to_value(&record).unwrap();
    assert!(encoded.get("processing").is_none());
    assert_eq!(encoded["id"], legacy["id"]);
}

#[test]
fn chat_processing_uses_stable_snake_case_names() {
    let wire = serde_json::json!({
        "trajectory_id": "t", "state": "couldnt_finish", "stage": null, "progress": null,
        "reason": "bad_output", "next_try_at": null, "can_process": true, "can_skip": true,
        "result": null, "new_activity": false
    });
    let chat: ChatProcessing = serde_json::from_value(wire.clone()).unwrap();
    assert_eq!(chat.state, ChatProcessingState::CouldntFinish);
    assert_eq!(serde_json::to_value(&chat).unwrap(), wire);
    let record: TrajectoryRecord =
        serde_json::from_value(trajectory(serde_json::json!({ "processing": wire }))).unwrap();
    assert_eq!(record.processing, Some(chat));
}
