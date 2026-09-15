use super::validation::{mutation_headers, organization_id, plan_id};

#[test]
fn path_identifiers_reject_escape_and_foreign_shapes() {
    assert_eq!(organization_id("org_abc123").unwrap(), "org_abc123");
    assert!(organization_id("org_a/b").is_err());
    assert!(organization_id("workspace_abc123").is_err());
    assert_eq!(plan_id("plan_safe-123").unwrap(), "plan_safe-123");
    assert!(plan_id("../plan").is_err());
    assert!(plan_id("").is_err());
}

#[test]
fn mutation_headers_require_a_safe_key_and_positive_version() {
    assert_eq!(
        mutation_headers(Some(7), "request_1").unwrap(),
        vec![
            ("Idempotency-Key", "request_1".to_string()),
            ("If-Match", "7".to_string()),
        ]
    );
    assert!(mutation_headers(None, "").is_err());
    assert!(mutation_headers(Some(0), "request_1").is_err());
}
