//! L1 schema contract for the conversation ledger.
//!
//! These tests assert the guarantees the writer, the read projections, and the
//! future cloud collector are all allowed to *assume*. They deliberately use raw
//! SQL rather than the writer API: the deliverable of L1 is the schema itself,
//! so a schema regression must fail here even if the writer is rewritten.
//!
//! Every constraint below exists because a specific corruption would otherwise
//! be silent:
//!
//! - a duplicate sequence would make history order ambiguous,
//! - a duplicate native event id would double-render a re-delivered event,
//! - an unchecked enum would let a typo become permanent history,
//! - a missing parent would leave an orphan the timeline cannot place.

use rusqlite::{params, Connection};

use crate::store::{tests::store_with_conversation, Store};

/// Insert one canonical item with the given overrides applied as raw values.
fn insert_item(
    connection: &Connection,
    id: &str,
    sequence: i64,
    source: &str,
    kind: &str,
    native_event_id: Option<&str>,
    text: Option<&str>,
) -> Result<(), rusqlite::Error> {
    connection
        .execute(
            "INSERT INTO conversation_items( \
               id, conversation_id, user_id, sequence, source, kind, \
               native_event_id, content_origin, text_content, created_at \
             ) VALUES(?1, 'conversation-1', 'user-1', ?2, ?3, ?4, ?5, 'human_provided', ?6, 100)",
            params![id, sequence, source, kind, native_event_id, text],
        )
        .map(|_| ())
}

fn locked(store: &Store) -> std::sync::MutexGuard<'_, Connection> {
    store.connection.lock().unwrap()
}

#[test]
fn an_item_sequence_is_unique_within_a_conversation() {
    let store = store_with_conversation();
    let connection = locked(&store);
    insert_item(&connection, "item-1", 1, "user", "user_message", None, None).unwrap();

    let error = insert_item(&connection, "item-2", 1, "harness", "activity", None, None)
        .expect_err("a duplicate sequence must be rejected by the database");

    assert!(
        error.to_string().contains("UNIQUE"),
        "expected a uniqueness failure, got: {error}"
    );
}

/// The host may re-deliver events after a restart. Dedupe has to be a database
/// guarantee, not a hopeful check in application code.
#[test]
fn a_native_event_id_cannot_be_recorded_twice_in_one_conversation() {
    let store = store_with_conversation();
    let connection = locked(&store);
    insert_item(
        &connection,
        "item-1",
        1,
        "harness",
        "assistant_message",
        Some("native-7"),
        None,
    )
    .unwrap();

    let error = insert_item(
        &connection,
        "item-2",
        2,
        "harness",
        "assistant_message",
        Some("native-7"),
        None,
    )
    .expect_err("a replayed native event must not create a second item");

    assert!(
        error.to_string().contains("UNIQUE"),
        "expected a uniqueness failure, got: {error}"
    );
}

/// Many items legitimately have no vendor-supplied identity. The unique index is
/// partial so those rows do not collide with each other on NULL.
#[test]
fn items_without_a_native_event_id_do_not_collide() {
    let store = store_with_conversation();
    let connection = locked(&store);

    insert_item(&connection, "item-1", 1, "host", "state", None, None).unwrap();
    insert_item(&connection, "item-2", 2, "host", "state", None, None).unwrap();

    let items: i64 = connection
        .query_row("SELECT COUNT(*) FROM conversation_items", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(items, 2);
}

#[test]
fn an_unknown_source_kind_or_origin_is_rejected() {
    let store = store_with_conversation();
    let connection = locked(&store);

    assert!(
        insert_item(
            &connection,
            "bad-source",
            1,
            "robot",
            "activity",
            None,
            None
        )
        .is_err(),
        "source must be constrained to the declared provenance set"
    );
    assert!(
        insert_item(&connection, "bad-kind", 2, "harness", "vibes", None, None).is_err(),
        "kind must be constrained to the declared item taxonomy"
    );
    assert!(
        connection
            .execute(
                "INSERT INTO conversation_items( \
                   id, conversation_id, user_id, sequence, source, kind, content_origin, created_at \
                 ) VALUES('bad-origin','conversation-1','user-1',3,'harness','activity','vibes',1)",
                [],
            )
            .is_err(),
        "content_origin must be constrained so provenance stays interpretable"
    );
}

#[test]
fn an_item_cannot_reference_a_conversation_that_does_not_exist() {
    let store = store_with_conversation();
    let connection = locked(&store);

    let error = connection
        .execute(
            "INSERT INTO conversation_items( \
               id, conversation_id, user_id, sequence, source, kind, content_origin, created_at \
             ) VALUES('orphan','conversation-missing','user-1',1,'user','user_message','human_provided',1)",
            [],
        )
        .expect_err("an orphan item must be impossible");

    assert!(
        error.to_string().contains("FOREIGN KEY"),
        "expected a foreign key failure, got: {error}"
    );
}

/// Test fixtures use a real harness binding.  The L3 reset removes all old
/// local development conversations rather than creating a false provenance
/// claim for them.
#[test]
fn a_new_conversation_has_an_explicit_harness_binding() {
    let store = store_with_conversation();
    let connection = locked(&store);

    let (harness, title_source, state, last_sequence, native_session): (
        String,
        String,
        String,
        i64,
        Option<String>,
    ) = connection
        .query_row(
            "SELECT harness_id, title_source, state, last_sequence, native_session_id \
             FROM conversations WHERE id='conversation-1'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();

    assert_eq!(harness, "codex");
    assert_eq!(title_source, "generated");
    assert_eq!(state, "ready");
    assert_eq!(last_sequence, 0);
    assert_eq!(native_session, None);
}

/// A conversation is never silently rebound to a different harness, so an
/// invalid lifecycle state must not be storable either.
#[test]
fn an_impossible_conversation_state_is_rejected_by_the_database() {
    let store = store_with_conversation();
    let connection = locked(&store);

    assert!(
        connection
            .execute(
                "UPDATE conversations SET state='thinking' WHERE id='conversation-1'",
                [],
            )
            .is_err(),
        "conversation lifecycle must be constrained"
    );
    connection
        .execute(
            "UPDATE conversations SET state='working' WHERE id='conversation-1'",
            [],
        )
        .unwrap();
}

#[test]
fn a_thread_can_point_at_its_last_active_conversation_but_not_at_a_missing_one() {
    let store = store_with_conversation();
    let connection = locked(&store);

    connection
        .execute(
            "UPDATE threads SET last_active_conversation_id='conversation-1' WHERE id='thread-1'",
            [],
        )
        .unwrap();

    let error = connection
        .execute(
            "UPDATE threads SET last_active_conversation_id='nope' WHERE id='thread-1'",
            [],
        )
        .expect_err("the restore pointer must never dangle");
    assert!(
        error.to_string().contains("FOREIGN KEY"),
        "expected a foreign key failure, got: {error}"
    );
}

#[test]
fn a_turn_ordinal_is_unique_and_its_native_turn_id_deduplicates() {
    let store = store_with_conversation();
    let connection = locked(&store);
    insert_item(&connection, "item-1", 1, "user", "user_message", None, None).unwrap();
    let insert_turn = |id: &str, ordinal: i64, native: Option<&str>| {
        connection.execute(
            "INSERT INTO conversation_turns( \
               id, conversation_id, user_item_id, ordinal, native_turn_id, harness_id, \
               started_at, created_at \
             ) VALUES(?1, 'conversation-1', 'item-1', ?2, ?3, 'codex', 1, 1)",
            params![id, ordinal, native],
        )
    };

    insert_turn("turn-1", 1, Some("native-turn-1")).unwrap();

    assert!(
        insert_turn("turn-2", 1, None).is_err(),
        "two turns must not share an ordinal"
    );
    assert!(
        insert_turn("turn-3", 2, Some("native-turn-1")).is_err(),
        "a replayed native turn must not create a second turn"
    );
    insert_turn("turn-4", 2, Some("native-turn-2")).unwrap();
}

/// Content addressing is what makes later validation and deduplication possible.
/// Two different byte streams may never claim one hash for one user.
#[test]
fn an_artifact_hash_is_unique_per_user_so_content_addressing_holds() {
    let store = store_with_conversation();
    let connection = locked(&store);
    let insert_artifact = |id: &str, sha: &str, bytes: i64| {
        connection.execute(
            "INSERT INTO artifact_objects( \
               id, user_id, sha256, byte_count, media_type, classification, storage_path, created_at \
             ) VALUES(?1, 'user-1', ?2, ?3, 'text/x-diff', 'patch', ?4, 1)",
            params![id, sha, bytes, format!("/artifacts/ab/{sha}")],
        )
    };

    insert_artifact("artifact-1", "abc123", 10).unwrap();

    assert!(
        insert_artifact("artifact-2", "abc123", 99).is_err(),
        "one hash must describe one immutable payload"
    );
    assert!(
        insert_artifact("artifact-3", "def456", -1).is_err(),
        "a negative byte count is not a payload"
    );
}

#[test]
fn one_item_can_link_the_same_artifact_only_once_per_relation() {
    let store = store_with_conversation();
    let connection = locked(&store);
    insert_item(&connection, "item-1", 1, "harness", "activity", None, None).unwrap();
    connection
        .execute(
            "INSERT INTO artifact_objects( \
               id, user_id, sha256, byte_count, media_type, classification, storage_path, created_at \
             ) VALUES('artifact-1','user-1','abc123',10,'text/x-diff','patch','/artifacts/ab/abc123',1)",
            [],
        )
        .unwrap();
    let link = |id: &str, relation: &str| {
        connection.execute(
            "INSERT INTO conversation_item_artifacts( \
               id, conversation_item_id, artifact_id, relation, created_at \
             ) VALUES(?1, 'item-1', 'artifact-1', ?2, 1)",
            params![id, relation],
        )
    };

    link("link-1", "patch").unwrap();
    link("link-2", "diff").unwrap();

    assert!(
        link("link-3", "patch").is_err(),
        "a duplicate link would double-count an artifact reference"
    );
}

#[test]
fn turn_evidence_records_a_verification_outcome_with_a_known_source() {
    let store = store_with_conversation();
    let connection = locked(&store);
    insert_item(&connection, "item-1", 1, "user", "user_message", None, None).unwrap();
    connection
        .execute(
            "INSERT INTO conversation_turns( \
               id, conversation_id, user_item_id, ordinal, harness_id, started_at, created_at \
             ) VALUES('turn-1','conversation-1','item-1',1,'codex',1,1)",
            [],
        )
        .unwrap();
    let insert_evidence = |id: &str, status: &str, source: &str| {
        connection.execute(
            "INSERT INTO turn_execution_evidence( \
               id, turn_id, thread_id, verification_status, outcome_source, recorded_at \
             ) VALUES(?1, 'turn-1', 'thread-1', ?2, ?3, 1)",
            params![id, status, source],
        )
    };

    insert_evidence("evidence-1", "passed", "local_check").unwrap();

    assert!(
        insert_evidence("evidence-2", "probably", "local_check").is_err(),
        "verification status must be constrained so evidence stays trustworthy"
    );
    assert!(
        insert_evidence("evidence-3", "passed", "vibes").is_err(),
        "an unattributable outcome is not evidence"
    );
}

/// The search index is external-content over a view, so "what is searchable" has
/// exactly one definition. Activity noise and tombstones must stay out of it.
#[test]
fn search_indexes_only_visible_message_text_and_survives_a_rebuild() {
    let store = store_with_conversation();
    let connection = locked(&store);
    insert_item(
        &connection,
        "item-1",
        1,
        "user",
        "user_message",
        None,
        Some("rename the ledger writer"),
    )
    .unwrap();
    insert_item(
        &connection,
        "item-2",
        2,
        "harness",
        "activity",
        None,
        Some("ran ledger tests in shell"),
    )
    .unwrap();
    insert_item(
        &connection,
        "item-3",
        3,
        "harness",
        "assistant_message",
        None,
        Some("deleted ledger note"),
    )
    .unwrap();
    connection
        .execute(
            "UPDATE conversation_items SET deleted_at=5 WHERE id='item-3'",
            [],
        )
        .unwrap();

    // A rebuild is the projection repair path; it must reproduce the same set.
    connection
        .execute(
            "INSERT INTO conversation_search_fts(conversation_search_fts) VALUES('rebuild')",
            [],
        )
        .unwrap();

    let mut statement = connection
        .prepare(
            "SELECT item.id FROM conversation_search_fts AS fts \
             JOIN conversation_items AS item ON item.rowid = fts.rowid \
             WHERE conversation_search_fts MATCH 'ledger' ORDER BY item.sequence",
        )
        .unwrap();
    let matched: Vec<String> = statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();

    assert_eq!(
        matched,
        vec!["item-1".to_string()],
        "search must expose visible message text only, not activity or tombstones"
    );

    connection
        .execute(
            "INSERT INTO conversation_search_fts(conversation_search_fts) VALUES('integrity-check')",
            [],
        )
        .expect("the external-content index must agree with its content view");
}
