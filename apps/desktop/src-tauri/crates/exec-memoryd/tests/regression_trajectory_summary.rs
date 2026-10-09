//! Trajectory rows carry the first request a person typed, not only a native ID.

use exec_memoryd::db::queries_trajectory::{
    get_trajectory, insert_or_get_trajectory, insert_trajectory_event, list_trajectories,
    TrajectoryFilter,
};

#[path = "support/memory_v2.rs"]
mod memory_v2;
use memory_v2::migrated_database;

#[test]
fn list_and_detail_expose_a_readable_session_summary() {
    let mut conn = migrated_database();
    let trajectory = insert_or_get_trajectory(
        &mut conn,
        "user",
        "codex",
        "rollout-2026-09-27T15-43-50-01a0e25b",
        Some("proj_alpha"),
        "hash",
        1_000,
        "full_auto",
        "codex session rollout-2026-09-27T15-43-50-01a0e25b",
    )
    .unwrap();
    let events = [
        (1, "developer", "This is an Exec Managed chat."),
        (
            2,
            "user",
            "# AGENTS.md instructions for ~/repo\n\n<INSTRUCTIONS>long</INSTRUCTIONS>",
        ),
        (
            3,
            "user",
            "<USER_REQUEST>\n  Fix the usage   button\nalignment\n</USER_REQUEST>",
        ),
        (4, "user", "Second request"),
    ];
    for (sequence, role, content) in events {
        insert_trajectory_event(
            &mut conn,
            &trajectory.id,
            &format!("key-{sequence}"),
            &format!("rev-{sequence}"),
            sequence,
            1_000 + sequence as i64,
            role,
            Some(role),
            None,
            Some(content),
            None,
            &format!("hash-{sequence}"),
            false,
            true,
        )
        .unwrap();
    }
    let untitled = insert_or_get_trajectory(
        &mut conn,
        "user",
        "pi",
        "pi-native",
        Some("proj_alpha"),
        "hash",
        900,
        "full_auto",
        "pi session pi-native",
    )
    .unwrap();

    let (page, _) = list_trajectories(
        &conn,
        &TrajectoryFilter {
            project_id: Some("proj_alpha"),
            ..Default::default()
        },
        10,
        None,
    )
    .unwrap();
    let summary = |id: &str| page.iter().find(|t| t.id == id).unwrap().summary.clone();
    assert_eq!(
        summary(&trajectory.id).as_deref(),
        Some("Fix the usage button alignment")
    );
    assert_eq!(
        summary(&untitled.id),
        None,
        "no request means no invented summary"
    );
    assert_eq!(
        get_trajectory(&conn, &trajectory.id)
            .unwrap()
            .summary
            .as_deref(),
        Some("Fix the usage button alignment")
    );
}
