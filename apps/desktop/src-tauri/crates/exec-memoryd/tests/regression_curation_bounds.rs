//! Bounded curation samples must include both the start and the end of long sessions.

use exec_memoryd::curation::{story, tagging, triage};
use exec_memoryd::db::queries_trajectory::{insert_or_get_trajectory, insert_trajectory_event};

#[path = "support/memory_v2.rs"]
mod memory_v2;

#[test]
fn long_trajectories_use_bounded_head_tail_sources_for_curation() {
    let mut conn = memory_v2::migrated_database();
    let proj_curation = memory_v2::project(&conn, "proj_curation").project_id;
    let trajectory = insert_or_get_trajectory(
        &mut conn,
        "user",
        "codex",
        "curation-long-trajectory",
        Some(proj_curation.as_str()),
        "workspace",
        1,
        "full_auto",
        "Long trajectory regression",
    )
    .unwrap();
    for sequence in 0..250 {
        let text = match sequence {
            150 => "event-150: error: bounded sample fails".to_string(),
            249 => "event-249: verified bounded sample passes".to_string(),
            _ => format!("event-{sequence:03}"),
        };
        insert_trajectory_event(
            &mut conn,
            &trajectory.id,
            &format!("long-key-{sequence}"),
            &format!("long-rev-{sequence}"),
            sequence,
            sequence as i64,
            "message",
            Some("agent"),
            None,
            Some(&text),
            None,
            &format!("long-hash-{sequence}"),
            false,
            true,
        )
        .unwrap();
    }

    let request = triage::request(&conn, &trajectory.id, "test-model").unwrap();
    let projection = request.state["events"].as_array().unwrap();
    assert_eq!(
        projection.len(),
        81,
        "40 head rows, marker, and 40 tail rows"
    );
    assert_eq!(projection[0]["text"], "event-000");
    assert_eq!(projection[39]["text"], "event-039");
    assert_eq!(projection[40]["omitted_events"], 170);
    assert_eq!(projection[41]["text"], "event-210");
    assert_eq!(
        projection[80]["text"],
        "event-249: verified bounded sample passes"
    );

    let events = tagging::load_events(&conn, &trajectory.id).unwrap();
    assert_eq!(
        events.len(),
        200,
        "L2 and L3 must not materialize all 250 rows"
    );
    assert_eq!(events[0].content_redacted.as_deref(), Some("event-000"));
    assert_eq!(events[99].content_redacted.as_deref(), Some("event-099"));
    assert_eq!(
        events[100].content_redacted.as_deref(),
        Some("event-150: error: bounded sample fails")
    );
    assert_eq!(
        events[199].content_redacted.as_deref(),
        Some("event-249: verified bounded sample passes")
    );

    let story = story::build_story(&events);
    let story_text = story["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|event| event["text"].as_str())
        .collect::<Vec<_>>();
    assert!(story_text
        .iter()
        .any(|text| text.contains("event-150: error")));
    assert!(story_text
        .iter()
        .any(|text| text.contains("event-249: verified")));
}
