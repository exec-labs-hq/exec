use rusqlite::params;

use super::super::message_fixture::{swarm, NOW};
use super::{StatusQuery, ROSTER_PAGE_MAX};

fn add_root_children(fixture: &super::super::message_fixture::Swarm, count: usize, state: &str) {
    let conn = fixture.store.lock_connection().unwrap();
    for idx in 0..count {
        let id = format!("worker-extra-{idx:03}");
        let name = format!("extra-{idx:03}");
        let path = format!("/root/{name}");
        let created_ms = NOW + (idx as i64);
        conn.execute(
            "INSERT INTO orchestration_workers(
               id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
               current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,name,path,turn_phase
             ) VALUES(?1,?2,'builtin_investigator','Investigator',0,'read_only',?3,'Look.',
                      ?4,1,?5,?5,?6,'worker',?7,?8,'running')",
            params![id, fixture.run_id, name, state, created_ms, fixture.root.id, name, path],
        )
        .unwrap();
    }
}

#[test]
fn parent_reads_digest_above_twelve_children_and_pages_children() {
    let fixture = swarm();
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET updated_at_ms = ?1 WHERE parent_worker_id = ?2",
            params![NOW, fixture.root.id],
        )
        .unwrap();
    // `swarm()` already creates 2 children of `/root` (`a` and `b`); add 13 more -> 15 total.
    add_root_children(&fixture, 13, "active");

    let status = fixture
        .store
        .orchestration_status(
            "conversation-1",
            &StatusQuery {
                roster: true,
                ..StatusQuery::default()
            },
            NOW + 500,
        )
        .unwrap();
    assert!(status.roster.is_empty());
    assert_eq!(status.omitted_roster_rows, 15);
    assert_eq!(status.digest.len(), 1);
    assert_eq!(status.digest[0].state, "running");
    assert_eq!(status.digest[0].count, 15);
    assert!(!status.digest[0].sample.is_empty() && status.digest[0].sample.len() <= 5);

    let unnarrowed = fixture
        .store
        .orchestration_children_page(
            "user-1",
            &fixture.run_id,
            Some("/root"),
            None,
            None,
            None,
            NOW + 500,
        )
        .unwrap();
    assert!(unnarrowed.children.is_empty());
    assert_eq!(unnarrowed.omitted_roster_rows, 15);
    assert_eq!(unnarrowed.digest.len(), 1);
    assert!(unnarrowed.has_more);
}

#[test]
fn expand_150_same_state_children_in_three_pages() {
    let fixture = swarm();
    // Remove the fixture descendants under `/root` so `/root` has exactly 150 running children.
    {
        let conn = fixture.store.lock_connection().unwrap();
        conn.execute(
            "DELETE FROM orchestration_workers WHERE id = ?1",
            params![fixture.leaf.id],
        )
        .unwrap();
        conn.execute(
            "DELETE FROM orchestration_workers WHERE parent_worker_id = ?1",
            params![fixture.root.id],
        )
        .unwrap();
    }
    add_root_children(&fixture, 150, "active");

    let mut collected = Vec::new();
    let mut cursor = None;
    for page_index in 0..3 {
        let page = fixture
            .store
            .orchestration_children_page(
                "user-1",
                &fixture.run_id,
                Some("/root"),
                Some("running"),
                cursor,
                Some(ROSTER_PAGE_MAX),
                NOW + 1_000,
            )
            .unwrap();
        assert_eq!(
            page.children.len(),
            50,
            "page {page_index} must hold 50 children"
        );
        assert_eq!(page.has_more, page_index < 2);
        cursor = page.page;
        collected.extend(page.children.into_iter().map(|row| row.path));
    }
    assert_eq!(collected.len(), 150);
    let unique: std::collections::BTreeSet<_> = collected.iter().collect();
    assert_eq!(
        unique.len(),
        150,
        "three pages must cover all 150 children without duplicates"
    );
}
