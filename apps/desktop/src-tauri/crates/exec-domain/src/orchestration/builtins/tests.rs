use super::*;

#[test]
fn every_built_in_is_resolvable_by_its_own_id() {
    for role in built_in_roles() {
        assert!(is_built_in(&role.id), "id must carry the reserved prefix");
        let resolved = built_in_role(&role.id).expect("built-in resolves by id");
        assert_eq!(resolved.name, role.name);
        assert!(
            !resolved.candidates.is_empty(),
            "a built-in must be runnable"
        );
    }
}

#[test]
fn every_built_in_is_resolvable_by_its_slug() {
    for role in built_in_roles() {
        assert!(
            is_built_in(&role.slug),
            "slug must be recognized as built-in"
        );
        let resolved = built_in_role(&role.slug).expect("built-in resolves by slug");
        assert_eq!(resolved.id, role.id);
        assert_eq!(resolved.name, role.name);
    }
}

#[test]
fn a_user_id_is_never_mistaken_for_a_built_in() {
    assert!(!is_built_in("adhoc_1234"));
    assert!(!is_built_in("b1c2d3e4-user-role"));
    assert!(built_in_role("not-a-builtin").is_none());
}

#[test]
fn capabilities_match_the_shipped_defaults() {
    let planner = built_in_role("builtin_planner").unwrap();
    assert!(planner.planner_capability && planner.mutation_capability == "mutating");
    let reviewer = built_in_role("builtin_reviewer").unwrap();
    assert!(!reviewer.planner_capability && reviewer.mutation_capability == "read_only");
}

#[test]
fn every_built_in_starts_with_one_opencode_primary_and_no_fallback() {
    for role in built_in_roles() {
        assert_eq!(
            role.candidates.len(),
            1,
            "{} must not add a default fallback",
            role.id
        );
        let primary = &role.candidates[0];
        assert_eq!(primary.position, 0);
        assert_eq!(primary.interface_mode, "managed");
        assert_eq!(primary.harness_id, "opencode");
    }
}
