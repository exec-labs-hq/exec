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
    assert!(
        planner.planner_capability
            && planner.can_delegate
            && planner.mutation_capability == "mutating"
    );
    let reviewer = built_in_role("builtin_reviewer").unwrap();
    assert!(
        !reviewer.planner_capability
            && !reviewer.can_delegate
            && reviewer.mutation_capability == "read_only"
    );
}

#[test]
fn a_mutating_built_in_starts_on_opencode_with_no_fallback() {
    for role in built_in_roles()
        .into_iter()
        .filter(|role| role.mutation_capability == "mutating")
    {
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

/// OpenCode cannot enforce read-only, so a read-only built-in that listed it could never
/// start. Every candidate of a read-only built-in must be able to.
#[test]
fn every_candidate_of_a_read_only_built_in_can_enforce_read_only() {
    use crate::sessions::requirements::enforces_read_only;
    for role in built_in_roles()
        .into_iter()
        .filter(|role| role.mutation_capability == "read_only")
    {
        assert!(!role.candidates.is_empty(), "{}", role.id);
        for candidate in &role.candidates {
            assert!(
                enforces_read_only(&candidate.harness_id),
                "{} lists {}",
                role.id,
                candidate.harness_id
            );
        }
    }
}

#[test]
fn a_general_purpose_catalog_covers_planning_creation_research_and_validation() {
    let roles = built_in_roles();
    assert_eq!(roles.len(), 8);
    for slug in [
        "planner",
        "implementer",
        "reviewer",
        "investigator",
        "writer",
        "analyst",
        "designer",
        "verifier",
    ] {
        let role = built_in_role(slug).expect("a general-purpose role is available");
        assert_eq!(role.id, format!("builtin_{slug}"));
        assert!(!role.instructions.contains("parent coding chat"));
        assert!(!role.summary.is_empty());
    }
    assert_eq!(built_in_role("implementer").unwrap().name, "Builder");
    assert_eq!(built_in_role("investigator").unwrap().name, "Researcher");
}
