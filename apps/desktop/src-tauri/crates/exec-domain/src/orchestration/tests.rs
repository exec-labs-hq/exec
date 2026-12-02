use crate::cloud_api::orchestration::{Role, RoleCandidate};

use super::routes::terminal_route;
use super::terminal::launch_prompt;

fn role_with(candidates: Vec<RoleCandidate>) -> Role {
    Role {
        id: "r".into(),
        built_in: false,
        slug: "r".into(),
        name: "R".into(),
        summary: String::new(),
        instructions: String::new(),
        mutation_capability: "read_only".into(),
        planner_capability: false,
        can_delegate: false,
        skill_id: None,
        candidates,
        route_customized: false,
        route_degraded: false,
    }
}

fn candidate(position: i64, mode: &str, harness: &str) -> RoleCandidate {
    RoleCandidate {
        position,
        interface_mode: mode.into(),
        harness_id: harness.into(),
        model_id: None,
        model_effort: None,
    }
}

#[test]
fn terminal_route_keeps_only_terminal_candidates_in_order_from_a_position() {
    let role = role_with(vec![
        candidate(0, "managed", "codex"),
        candidate(1, "terminal", "codex"),
        candidate(2, "terminal", "claude_code"),
    ]);
    let route = terminal_route(&role, 0);
    assert_eq!(route.len(), 2);
    assert_eq!(route[0].harness_id, "codex");
    assert_eq!(route[1].harness_id, "claude_code");
    // Starting past the first terminal candidate drops it.
    assert_eq!(terminal_route(&role, 2).len(), 1);
    // A managed-only role yields no terminal route at all.
    let managed = role_with(vec![candidate(0, "managed", "codex")]);
    assert!(terminal_route(&managed, 0).is_empty());
}

#[test]
fn a_launch_prompt_is_declined_when_it_cannot_be_a_command_line_argument() {
    assert_eq!(
        launch_prompt("Review the failing test."),
        Some("Review the failing test.".into())
    );
    // A message beginning with a dash would be parsed as an option.
    assert_eq!(launch_prompt("--force everything"), None);
    assert_eq!(launch_prompt("   "), None);
}
