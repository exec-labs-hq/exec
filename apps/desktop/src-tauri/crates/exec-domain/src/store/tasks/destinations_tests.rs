use super::identity_fixture::{fixture, patch};
use super::*;
use rusqlite::params;

#[test]
fn personal_destinations_are_paged_owner_scoped_and_cursor_bound_to_search() {
    let store = fixture();
    let first = store
        .personal_destination_page("u", None, PersonalNameMatch::Prefix, None, 2)
        .unwrap();
    assert_eq!(
        first
            .items
            .iter()
            .map(|row| row.conversation_id.as_str())
            .collect::<Vec<_>>(),
        ["gamma", "beta"]
    );
    let second = store
        .personal_destination_page(
            "u",
            None,
            PersonalNameMatch::Prefix,
            first.next_cursor.as_deref(),
            2,
        )
        .unwrap();
    assert_eq!(second.items[0].conversation_id, "alpha");
    assert!(second.next_cursor.is_none());
    assert!(store
        .personal_destination_page("other", None, PersonalNameMatch::Prefix, None, 2)
        .unwrap()
        .items
        .is_empty());
    assert!(store
        .personal_destination_page(
            "u",
            Some("beta"),
            PersonalNameMatch::Prefix,
            first.next_cursor.as_deref(),
            2
        )
        .is_err());
    assert!(store
        .personal_destination_page("u", None, PersonalNameMatch::Prefix, Some("bad"), 2)
        .is_err());
    assert!(store
        .personal_destination_page("u", None, PersonalNameMatch::Prefix, None, 51)
        .is_err());
}

#[test]
fn personal_destination_name_lookup_is_exact_or_literal_prefix_and_preserves_ambiguity() {
    let store = fixture();
    for (id, name) in [
        ("alpha", "Research"),
        ("beta", "Research"),
        ("gamma", "Research notes"),
    ] {
        store
            .update_personal_identity("u", id, patch(Some(name), AppearancePatch::Unchanged))
            .unwrap();
    }
    let exact = store
        .personal_destination_page("u", Some("research"), PersonalNameMatch::Exact, None, 1)
        .unwrap();
    assert_eq!(exact.items.len(), 1);
    assert!(
        exact.next_cursor.is_some(),
        "truncated duplicates must never claim a unique match"
    );
    let prefix = store
        .personal_destination_page("u", Some("Res"), PersonalNameMatch::Prefix, None, 5)
        .unwrap();
    assert_eq!(prefix.items.len(), 3);
    for literal in ["%", "_", "\\"] {
        assert!(store
            .personal_destination_page("u", Some(literal), PersonalNameMatch::Prefix, None, 5)
            .unwrap()
            .items
            .is_empty());
    }
    let db = store.lock_connection().unwrap();
    for (query, index) in [
        ("Res", "conversations_personal_title_idx"),
        ("", "conversations_personal_recent_idx"),
    ] {
        let sql = format!(
            "EXPLAIN QUERY PLAN {}",
            super::destinations::destination_sql(query, PersonalNameMatch::Prefix)
        );
        let plan = db
            .prepare(&sql)
            .unwrap()
            .query_map(
                params!["u", "Res%", Option::<i64>::None, Option::<String>::None, 16],
                |row| row.get::<_, String>(3),
            )
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
            .join(" ");
        assert!(plan.contains(index), "{plan}");
        assert!(
            !plan.contains("conversations_user_recent_idx"),
            "project history must not be scanned: {plan}"
        );
    }
}
