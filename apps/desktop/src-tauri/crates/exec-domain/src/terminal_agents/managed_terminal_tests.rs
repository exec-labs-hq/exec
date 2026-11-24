use super::*;

#[test]
fn the_managed_terminal_id_is_its_own_shape_and_rejects_hostile_input() {
    assert_eq!(
        AgentId::parse("terminal:managed:codex").unwrap(),
        AgentId::ManagedTerminal("codex".into())
    );
    for hostile in [
        "terminal:managed:",
        "terminal:managed:../codex",
        "terminal:managed:a b",
        "terminal:managed:a:b",
    ] {
        assert!(AgentId::parse(hostile).is_err(), "accepted {hostile:?}");
    }
}

#[test]
fn the_managed_terminal_catalog_lists_each_executable_once_and_never_joins_the_curated_items() {
    let store = Store::open_in_memory().expect("in-memory store opens");
    let catalog = TerminalAgentService::new().catalog(&store, "user").unwrap();
    let mut keys = std::collections::HashSet::new();
    for item in &catalog.managed_terminals {
        let AgentId::ManagedTerminal(provider) = AgentId::parse(&item.id).unwrap() else {
            panic!("{} is not a managed terminal id", item.id);
        };
        let profile = managed_session_resume_profile(&provider).expect("a reviewed profile");
        assert!(
            keys.insert(profile.executable_key),
            "{provider} repeats an executable"
        );
        assert_eq!(item.source, "managed");
        assert_eq!(item.experience, "terminal");
        assert!(!item.can_write_lessons);
        assert_eq!(item.readiness == AgentReadiness::Ready, item.terminal.found);
    }
    let antigravity: Vec<_> = catalog
        .managed_terminals
        .iter()
        .filter(|item| item.display_name == "Antigravity")
        .map(|item| (item.id.as_str(), item.icon.as_str()))
        .collect();
    assert_eq!(
        antigravity,
        [("terminal:managed:antigravity_cli", "antigravity_cli")]
    );
    assert!(catalog.items.iter().all(|item| item.source != "managed"));
}

/// A stand-in program the person pointed Codex at, so the launch is hermetic.
fn store_with_codex_at(dir: &std::path::Path) -> (Store, std::path::PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let program = dir.join("codex");
    std::fs::write(&program, "#!/bin/sh\n").unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    let store = crate::store::tests::store_with_conversation();
    let canonical = std::fs::canonicalize(&program).unwrap();
    store
        .set_harness_executable_path("user-1", "codex", canonical.to_str(), 1)
        .unwrap();
    (store, canonical)
}

#[test]
fn codex_opens_interactively_with_a_literal_prompt_argument() {
    let dir = tempfile::tempdir().unwrap();
    let (store, program) = store_with_codex_at(dir.path());
    let service = TerminalAgentService::new();
    let launch = service
        .resolve_launch(&store, "user-1", "terminal:managed:codex", None)
        .unwrap();
    assert_eq!(
        (launch.program, launch.args, launch.display_name),
        (program, vec![], "Codex".to_string())
    );
    let prompt = "resume";
    let launch = service
        .resolve_launch(&store, "user-1", "terminal:managed:codex", Some(prompt))
        .unwrap();
    assert_eq!(launch.args, ["--", prompt]);
    let long = "é".repeat(MAX_LAUNCH_PROMPT_BYTES / 2 + 1);
    for prompt in ["-flag", "! text", "/command", "\0", long.as_str()] {
        let refused = service
            .resolve_launch(&store, "user-1", "terminal:managed:codex", Some(prompt))
            .unwrap_err();
        assert_eq!(refused.code, "terminal_agent.invalid");
    }
}

#[test]
fn a_managed_terminal_cannot_be_unknown_headless_or_toggled_as_a_terminal_agent() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _) = store_with_codex_at(dir.path());
    let service = TerminalAgentService::new();
    let unknown = service
        .resolve_launch(&store, "user-1", "terminal:managed:nonesuch", None)
        .unwrap_err();
    assert_eq!(unknown.code, "terminal_agent.definition_unavailable");
    let headless = service
        .resolve_headless_launch(&store, "user-1", "terminal:managed:codex", "hi")
        .unwrap_err();
    assert_eq!(headless.code, "terminal_agent.no_headless_mode");
    let toggled = service
        .set_enabled(&store, "user-1", "terminal:managed:codex", false)
        .unwrap_err();
    assert_eq!(toggled.code, "terminal_agent.invalid");
}

#[test]
fn copilot_and_both_antigravity_ids_use_reviewed_interactive_prompt_flags() {
    let dir = tempfile::tempdir().unwrap();
    let (store, program) = store_with_codex_at(dir.path());
    for key in ["copilot", "antigravity_cli"] {
        store
            .set_harness_executable_path("user-1", key, program.to_str(), 1)
            .unwrap();
    }
    let service = TerminalAgentService::new();
    let prompt = "Explain this project";
    for (id, flag) in [
        ("terminal:managed:copilot", "-i"),
        ("terminal:managed:antigravity_cli", "--prompt-interactive"),
        ("terminal:managed:antigravity", "--prompt-interactive"),
    ] {
        let launch = service
            .resolve_launch(&store, "user-1", id, Some(prompt))
            .unwrap();
        assert_eq!(launch.program, program);
        assert_eq!(launch.args, [flag, prompt]);
    }
}

#[test]
fn opencode_starts_without_a_prompt_and_refuses_an_argv_message() {
    let dir = tempfile::tempdir().unwrap();
    let (store, program) = store_with_codex_at(dir.path());
    store
        .set_harness_executable_path("user-1", "opencode", program.to_str(), 1)
        .unwrap();
    let service = TerminalAgentService::new();
    let launch = service
        .resolve_launch(&store, "user-1", "terminal:managed:opencode", None)
        .unwrap();
    assert_eq!(launch.program, program);
    assert!(launch.args.is_empty());
    let refused = service
        .resolve_launch(&store, "user-1", "terminal:managed:opencode", Some("hello"))
        .unwrap_err();
    assert_eq!(refused.code, "terminal_agent.invalid");
}

#[test]
fn managed_catalog_and_launch_revalidate_an_explicit_executable_override() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let (store, program) = store_with_codex_at(dir.path());
    let service = TerminalAgentService::new();
    let codex = || {
        service
            .catalog(&store, "user-1")
            .unwrap()
            .managed_terminals
            .into_iter()
            .find(|item| item.id == "terminal:managed:codex")
            .unwrap()
    };

    let installed = codex();
    assert_eq!(installed.readiness, AgentReadiness::Ready);
    assert_eq!(installed.reason, None);
    assert!(installed.terminal.found);
    assert_eq!(installed.terminal.location.as_deref(), Some("codex"));

    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o600)).unwrap();
    for invalid in ["non-executable", "missing"] {
        if invalid == "missing" {
            std::fs::remove_file(&program).unwrap();
        }
        let unavailable = codex();
        assert_eq!(
            unavailable.readiness,
            AgentReadiness::NotInstalled,
            "{invalid}"
        );
        assert_eq!(unavailable.reason, Some(REASON_NOT_FOUND), "{invalid}");
        assert!(!unavailable.terminal.found, "{invalid}");
        let refused = service
            .resolve_launch(&store, "user-1", "terminal:managed:codex", None)
            .unwrap_err();
        assert_eq!(refused.code, "terminal_agent.not_found", "{invalid}");
    }
}
