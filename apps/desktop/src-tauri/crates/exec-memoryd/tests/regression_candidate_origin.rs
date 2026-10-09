//! Every candidate comes from a scan, so every candidate has a score, a level and a
//! relation to existing memory. A row missing any of them is corrupt and must say so,
//! not borrow a default.

use exec_memory_protocol::CandidateRelation;
use exec_memoryd::db::queries_candidate::get_candidate;
use exec_memoryd::db::queries_candidate_list::list_candidate_page_for_project;

#[path = "support/memory_v2.rs"]
mod memory_v2;

fn insert_at(conn: &rusqlite::Connection, id: &str, origin: &str, relation: Option<&str>, at: i64) {
    conn.execute(
        "INSERT INTO memory_candidates
         (id, scope_kind, title, body, labels, refs_json, status, origin, confidence, content_hash, created_at, relation)
         VALUES (?1, 'user_global', 'Title', 'Body', '', '[]', 'pending', ?2, 1.0, ?1, ?4, ?3)",
        rusqlite::params![id, origin, relation, at],
    )
    .unwrap();
}

fn insert(conn: &rusqlite::Connection, id: &str, origin: &str, relation: Option<&str>) {
    insert_at(conn, id, origin, relation, 1);
}

/// A good lesson, a corrupt one, then another good lesson, newest first.
fn good_bad_good(conn: &rusqlite::Connection) {
    insert_at(conn, "newest", "scan", Some("new"), 3);
    insert_at(conn, "corrupt", "legacy", None, 2);
    insert_at(conn, "oldest", "scan", Some("new"), 1);
}

fn ids(page: &exec_memory_protocol::responses::CandidatePage) -> Vec<String> {
    page.candidates.iter().map(|c| c.id.clone()).collect()
}

#[test]
fn a_scan_candidate_always_reads_with_a_level() {
    let conn = memory_v2::migrated_database();
    insert(&conn, "scan-row", "scan", Some("new"));
    let candidate = get_candidate(&conn, "scan-row").unwrap();
    assert_eq!(
        candidate.confidence_level,
        exec_memory_protocol::ConfidenceLevel::High
    );
}

#[test]
fn a_candidate_that_is_not_a_scan_is_refused_instead_of_shown_with_no_level() {
    let conn = memory_v2::migrated_database();
    insert(&conn, "old-row", "legacy", Some("new"));
    assert!(get_candidate(&conn, "old-row").is_err());
}

#[test]
fn a_scan_candidate_always_reads_with_a_relation() {
    let conn = memory_v2::migrated_database();
    for (id, stored, expected) in [
        ("a", "new", CandidateRelation::New),
        ("b", "adds_detail", CandidateRelation::AddsDetail),
        ("c", "replaces", CandidateRelation::Replaces),
    ] {
        insert(&conn, id, "scan", Some(stored));
        assert_eq!(get_candidate(&conn, id).unwrap().relation, expected);
    }
}

#[test]
fn a_candidate_with_no_relation_is_refused_instead_of_defaulting_to_new() {
    let conn = memory_v2::migrated_database();
    insert(&conn, "no-relation", "scan", None);
    assert!(get_candidate(&conn, "no-relation").is_err());
}

#[test]
fn one_corrupt_row_does_not_hide_the_good_lessons_around_it() {
    let conn = memory_v2::migrated_database();
    good_bad_good(&conn);
    let page = list_candidate_page_for_project(&conn, None, None, 10, None).unwrap();
    assert_eq!(ids(&page), ["newest", "oldest"]);
    assert_eq!(page.next_cursor, None);
}

#[test]
fn paging_one_at_a_time_still_reaches_every_good_lesson_past_a_corrupt_row() {
    let conn = memory_v2::migrated_database();
    good_bad_good(&conn);
    let (mut seen, mut cursor) = (Vec::new(), None::<String>);
    for _ in 0..10 {
        let page =
            list_candidate_page_for_project(&conn, None, None, 1, cursor.as_deref()).unwrap();
        seen.extend(ids(&page));
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(seen, ["newest", "oldest"]);
    assert_eq!(
        cursor, None,
        "paging must end instead of looping on the corrupt row"
    );
}

#[test]
fn opening_a_corrupt_row_reads_as_not_found() {
    let conn = memory_v2::migrated_database();
    insert(&conn, "corrupt", "legacy", None);
    assert!(matches!(
        get_candidate(&conn, "corrupt"),
        Err(exec_memory_protocol::errors::MemoryProtocolError::NotFound(
            _
        ))
    ));
}
