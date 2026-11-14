use super::*;

#[test]
fn defaults_have_one_managed_primary() {
    let s = MemorySettings::default();
    assert_eq!(s.writer_route.candidates.len(), 1);
    assert_eq!((s.agent_session_write_cap, s.lessons_per_day), (10, 10));
}

#[test]
fn patch_ranges_and_route_rules() {
    assert!(SettingsPatch {
        lessons_per_day: Some(0),
        ..Default::default()
    }
    .validate()
    .is_err());
    assert!(SettingsPatch {
        lessons_per_day: Some(101),
        ..Default::default()
    }
    .validate()
    .is_err());
    assert!(SettingsPatch {
        agent_session_write_cap: Some(51),
        ..Default::default()
    }
    .validate()
    .is_err());
    let dup = WriterRoute {
        candidates: vec![
            WriterRouteCandidate {
                interface_mode: "managed".into(),
                harness_id: "codex".into(),
                model_id: None,
                model_effort: None,
            },
            WriterRouteCandidate {
                interface_mode: "managed".into(),
                harness_id: "codex".into(),
                model_id: None,
                model_effort: None,
            },
        ],
    };
    assert!(SettingsPatch {
        writer_route: Some(dup),
        ..Default::default()
    }
    .validate()
    .is_err());
    let terminal = WriterRoute {
        candidates: vec![WriterRouteCandidate {
            interface_mode: "terminal".into(),
            harness_id: "terminal:curated:copilot".into(),
            model_id: None,
            model_effort: None,
        }],
    };
    assert!(SettingsPatch {
        writer_route: Some(terminal),
        ..Default::default()
    }
    .validate()
    .is_ok());
    let invalid_mode = WriterRoute {
        candidates: vec![WriterRouteCandidate {
            interface_mode: "unknown_mode".into(),
            harness_id: "copilot".into(),
            model_id: None,
            model_effort: None,
        }],
    };
    assert!(SettingsPatch {
        writer_route: Some(invalid_mode),
        ..Default::default()
    }
    .validate()
    .is_err());
    assert!(SettingsPatch {
        writer_route: Some(MemorySettings::default().writer_route),
        ..Default::default()
    }
    .validate()
    .is_ok());
}

#[test]
fn unsupported_writer_agent_cannot_be_saved() {
    let mut route = WriterRoute {
        candidates: vec![WriterRouteCandidate {
            interface_mode: "managed".into(),
            harness_id: "unsupported_agent".into(),
            model_id: None,
            model_effort: None,
        }],
    };
    assert!(matches!(
        SettingsPatch { writer_route: Some(route.clone()), ..Default::default() }.validate(),
        Err(message) if message == "choose a supported coding agent for lesson writing"
    ));
    route.candidates[0].harness_id = "opencode".into();
    assert!(SettingsPatch {
        writer_route: Some(route.clone()),
        ..Default::default()
    }
    .validate()
    .is_ok());
    route.candidates[0].harness_id = "codex".into();
    assert!(SettingsPatch {
        writer_route: Some(route),
        ..Default::default()
    }
    .validate()
    .is_ok());
}

#[test]
fn all_promoted_managed_agents_are_valid_lesson_writers() {
    for id in CERTIFIED_WRITER_AGENTS {
        let route = WriterRoute {
            candidates: vec![WriterRouteCandidate {
                interface_mode: "managed".into(),
                harness_id: (*id).into(),
                model_id: None,
                model_effort: None,
            }],
        };
        assert!(
            SettingsPatch {
                writer_route: Some(route),
                ..Default::default()
            }
            .validate()
            .is_ok(),
            "{id} must be accepted as a managed lesson writer"
        );
    }
}

#[test]
fn a_route_mode_must_match_the_kind_of_its_agent_id() {
    let candidate = |mode: &str, id: &str| WriterRoute {
        candidates: vec![WriterRouteCandidate {
            interface_mode: mode.into(),
            harness_id: id.into(),
            model_id: None,
            model_effort: None,
        }],
    };
    for (mode, id) in [
        ("terminal", "pi"),
        ("managed", "terminal:curated:antigravity"),
        ("terminal", "terminal:"),
        ("terminal", "terminal:curated:"),
        ("terminal", "terminal:bogus:agy"),
        ("terminal", "terminal:curated:droid"),
        ("terminal", "terminal:curated:a b"),
        ("terminal", "terminal:curated:a:b"),
    ] {
        assert!(
            SettingsPatch {
                writer_route: Some(candidate(mode, id)),
                ..Default::default()
            }
            .validate()
            .is_err(),
            "{mode} with {id}"
        );
    }
}

#[test]
fn droid_is_not_a_certified_lesson_writer() {
    let patch = SettingsPatch {
        writer_route: Some(WriterRoute {
            candidates: vec![WriterRouteCandidate {
                interface_mode: "terminal".into(),
                harness_id: "terminal:curated:droid".into(),
                model_id: None,
                model_effort: None,
            }],
        }),
        ..Default::default()
    };
    assert!(patch.validate().is_err());
}
