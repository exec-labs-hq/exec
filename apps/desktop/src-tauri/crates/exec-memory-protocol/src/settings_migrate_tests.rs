use super::*;

fn cand(mode: &str, id: &str, model: Option<&str>, effort: Option<&str>) -> WriterRouteCandidate {
    WriterRouteCandidate {
        interface_mode: mode.into(),
        harness_id: id.into(),
        model_id: model.map(Into::into),
        model_effort: effort.map(Into::into),
    }
}

fn migrated(candidates: Vec<WriterRouteCandidate>) -> Vec<WriterRouteCandidate> {
    let mut route = WriterRoute { candidates };
    migrate_writer_route(&mut route);
    route.candidates
}

#[test]
fn promoted_terminal_writers_become_managed_with_model_and_effort_kept() {
    for id in ["copilot", "kimi_code", "grok_build", "cursor", "hermes"] {
        let out = migrated(vec![cand(
            "terminal",
            &format!("terminal:curated:{id}"),
            Some("m1"),
            Some("high"),
        )]);
        assert_eq!(
            out,
            vec![cand("managed", id, Some("m1"), Some("high"))],
            "{id}"
        );
    }
}

#[test]
fn antigravity_terminal_writer_becomes_the_managed_cli_id() {
    for old in [
        "terminal:curated:antigravity",
        "terminal:curated:antigravity_cli",
    ] {
        let out = migrated(vec![cand("terminal", old, Some("m"), None)]);
        assert_eq!(
            out,
            vec![cand("managed", "antigravity_cli", Some("m"), None)]
        );
    }
}

#[test]
fn retired_writers_fall_back_to_the_default_and_duplicates_collapse() {
    let out = migrated(vec![cand(
        "terminal",
        "terminal:curated:command_code",
        Some("x"),
        None,
    )]);
    assert_eq!(out, vec![cand("managed", DEFAULT_WRITER_AGENT, None, None)]);

    let out = migrated(vec![
        cand("terminal", "terminal:curated:qwen_code", None, None),
        cand("managed", "qwen_code", None, None),
    ]);
    assert_eq!(out, vec![cand("managed", DEFAULT_WRITER_AGENT, None, None)]);

    let out = migrated(vec![
        cand("managed", "codex", Some("a"), None),
        cand("terminal", "terminal:curated:command_code", None, None),
    ]);
    assert_eq!(out.len(), 2);
    assert_eq!(out[1].harness_id, DEFAULT_WRITER_AGENT);
}

#[test]
fn current_and_custom_routes_are_untouched() {
    let route = vec![
        cand("managed", "codex", Some("m"), Some("low")),
        cand("terminal", "terminal:custom:mine", None, None),
        cand("terminal", "terminal:curated:droid", None, None),
    ];
    assert_eq!(migrated(route.clone()), route);
}
