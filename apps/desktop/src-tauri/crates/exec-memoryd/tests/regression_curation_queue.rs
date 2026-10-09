//! T10: curation jobs are isolated from source synchronization jobs.

use exec_memoryd::db::queries_trajectory::insert_or_get_trajectory;
use exec_memoryd::queue::job::enqueue_curation;
use exec_memoryd::queue::lease::{lease_next_job, QueueLane};

#[path = "support/memory_v2.rs"]
mod memory_v2;

#[test]
fn curation_jobs_coalesce_and_do_not_starve_the_sync_lane() {
    let mut conn = memory_v2::migrated_database();
    let proj_curation = memory_v2::project(&conn, "proj_curation").project_id;
    let trajectory = insert_or_get_trajectory(
        &mut conn,
        "user",
        "codex",
        "session-curation",
        Some(proj_curation.as_str()),
        "workspace",
        1,
        "full_auto",
        "Curation queue",
    )
    .unwrap();

    let first = enqueue_curation(&mut conn, &trajectory.id, 4).unwrap();
    let second = enqueue_curation(&mut conn, &trajectory.id, 12).unwrap();
    assert_eq!(first, second, "an active chat has one curation job");

    assert!(lease_next_job(&mut conn, "sync", 60, QueueLane::Sync)
        .unwrap()
        .is_none());
    let curation = lease_next_job(&mut conn, "curator", 60, QueueLane::Curation)
        .unwrap()
        .expect("curation lane leases the curation job");
    assert_eq!(curation.id, first);
    assert_eq!(curation.priority, 12);
}
