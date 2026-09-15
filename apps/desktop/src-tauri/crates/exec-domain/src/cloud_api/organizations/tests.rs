use super::validation::{bounded, organization_id, page_query, user_id, MAX_NAME_BYTES};

#[test]
fn identifier_guards_reject_path_traversal_and_foreign_shapes() {
    assert!(organization_id("org_2abcXYZ").is_ok());
    for invalid in [
        "org_",
        "org_../../etc",
        "user_1",
        "org_1/members",
        "",
        "org_ä",
    ] {
        assert!(
            organization_id(invalid).is_err(),
            "organization id {invalid:?} must be rejected"
        );
    }
    assert!(user_id("user_2abcXYZ").is_ok());
    for invalid in ["user_", "org_1", "user_1/../x", ""] {
        assert!(
            user_id(invalid).is_err(),
            "user id {invalid:?} must be rejected"
        );
    }
}

#[test]
fn page_limits_are_clamped_before_leaving_the_desktop() {
    assert_eq!(page_query(None, Some(0)).unwrap()[0].1, "1");
    assert_eq!(page_query(None, Some(1_000_000)).unwrap()[0].1, "100");
    assert!(page_query(Some("x".repeat(513)), None).is_err());
    assert!(page_query(Some(String::new()), None).unwrap().is_empty());
}

#[test]
fn bounded_rejects_empty_and_oversized_values() {
    assert!(bounded("Acme", MAX_NAME_BYTES).is_ok());
    assert!(bounded("   ", MAX_NAME_BYTES).is_err());
    assert!(bounded(&"a".repeat(MAX_NAME_BYTES + 1), MAX_NAME_BYTES).is_err());
}
