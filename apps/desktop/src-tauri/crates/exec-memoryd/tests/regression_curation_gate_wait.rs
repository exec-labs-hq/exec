//! A closed classifier gate makes curation wait instead of cycling every job.

use chrono::Utc;
use exec_memory_protocol::CurationStep;
use exec_memoryd::curation::{curation_next, CurationGates};
use exec_memoryd::db::queries_trajectory::insert_or_get_trajectory;
use exec_memoryd::queue::job::enqueue_curation;

#[path = "support/memory_v2.rs"]
mod memory_v2;

#[test]
fn closed_classifier_gate_idles_for_the_gate_instead_of_the_floor() {
    let mut conn = memory_v2::migrated_database();
    let project = memory_v2::project(&conn, "proj_gate").project_id;
    let trajectory = insert_or_get_trajectory(
        &mut conn,
        "user",
        "codex",
        "gate-wait",
        Some(project.as_str()),
        "workspace",
        1,
        "full_auto",
        "Gate wait regression",
    )
    .unwrap();
    enqueue_curation(&mut conn, &trajectory.id, 10).unwrap();
    let gates = CurationGates::default();
    gates.classifier_failed(Utc::now().timestamp(), None);

    let CurationStep::Idle { retry_in_ms } =
        curation_next(&mut conn, &gates, Some("test-model")).unwrap()
    else {
        panic!("a closed gate must idle");
    };

    assert!(
        (1_000..=30_000).contains(&retry_in_ms),
        "waited {retry_in_ms}ms"
    );
}
