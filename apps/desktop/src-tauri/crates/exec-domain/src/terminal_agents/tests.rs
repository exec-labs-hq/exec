use super::*;

#[test]
fn id_grammar_accepts_only_the_three_shapes() {
    assert_eq!(
        AgentId::parse("terminal:curated:droid").unwrap(),
        AgentId::CuratedTerminal("droid".into())
    );
    assert_eq!(
        AgentId::parse("chat:codex").unwrap(),
        AgentId::Chat("codex".into())
    );
    assert!(AgentId::parse("terminal:custom:abc123").is_ok());

    for hostile in [
        "",
        "droid",
        "terminal:droid",
        "terminal:curated:",
        "terminal:curated:../../etc/passwd",
        "terminal:curated:a b",
        "terminal:curated:a:b",
        "chat:../codex",
    ] {
        assert!(AgentId::parse(hostile).is_err(), "accepted {hostile:?}");
    }
}

#[test]
fn curated_catalog_is_internally_consistent() {
    let mut seen_ids = std::collections::HashSet::new();
    let mut seen_order = std::collections::HashSet::new();
    for descriptor in CURATED_TERMINAL_AGENTS {
        assert!(
            seen_ids.insert(descriptor.id),
            "duplicate id {}",
            descriptor.id
        );
        assert!(
            seen_order.insert(descriptor.order),
            "duplicate order on {}",
            descriptor.id
        );
        assert!(AgentId::parse(&curated_qualified_id(descriptor.id)).is_ok());
        assert!(!descriptor.program_candidates.is_empty());
        assert!(!descriptor.probe_args.is_empty());
        assert!(descriptor.installation_url.starts_with("https://"));
        assert!(!descriptor.executable_key.is_empty());
        assert!(
            !descriptor.platforms.contains(&Platform::Windows),
            "{} claims Windows support that this release does not ship",
            descriptor.id
        );
    }
}

#[test]
fn curated_enablement_defaults_on_and_records_only_the_exception() {
    let id = curated_qualified_id("prime_agent");
    let untouched = HashSet::new();
    assert!(
        curated_is_enabled(&untouched, &id),
        "an agent nobody has touched must be launchable without a stored row"
    );

    // `set_enabled(false)` writes the sentinel key as enabled=1.
    let disabled = HashSet::from([curated_disabled_key(&id)]);
    assert!(!curated_is_enabled(&disabled, &id));

    // The bug this guards: reading the positive key instead of the sentinel
    // made every curated agent resolve as disabled, because the positive key
    // is never written.
    let positive_key_only = HashSet::from([id.clone()]);
    assert!(curated_is_enabled(&positive_key_only, &id));

    // The sentinel must not collide with the id space it shadows.
    assert_ne!(curated_disabled_key(&id), id);
    assert!(AgentId::parse(&curated_disabled_key(&id)).is_err());
}

#[test]
fn version_extraction_requires_a_version_shape() {
    assert_eq!(extract_version("tool 0.14.1").as_deref(), Some("0.14.1"));
    assert_eq!(
        extract_version("v1.2.3-beta").as_deref(),
        Some("1.2.3-beta")
    );
    assert_eq!(extract_version("codex-cli 2.0").as_deref(), Some("2.0"));
    // An exit-zero help page must not read as a verified version.
    assert_eq!(
        extract_version("Usage: tool [options]\n  --help  Show help"),
        None
    );
    assert_eq!(extract_version(""), None);
}

fn draft(program: &str, launch: &[&str], probe: &[&str]) -> TerminalAgentDraft {
    TerminalAgentDraft {
        label: "Local Build Assistant".into(),
        description: None,
        program: program.into(),
        launch_args: launch.iter().map(|a| a.to_string()).collect(),
        probe_args: probe.iter().map(|a| a.to_string()).collect(),
        enabled: true,
    }
}

#[test]
fn draft_validation_rejects_unsafe_and_incomplete_input() {
    // A relative program would resolve against a PATH that can differ
    // between validation and launch.
    assert!(ValidatedDraft::new(&draft("my-agent", &[], &["--version"])).is_err());
    assert!(ValidatedDraft::new(&draft("/bin/sh", &[], &[])).is_err());
    assert!(ValidatedDraft::new(&draft("/bin/sh", &[""], &["--version"])).is_err());
    assert!(ValidatedDraft::new(&draft("/bin/sh", &["   "], &["--version"])).is_err());
    assert!(ValidatedDraft::new(&draft("/no/such/binary", &[], &["--version"])).is_err());

    let mut empty_label = draft("/bin/sh", &[], &["--version"]);
    empty_label.label = "  ".into();
    assert!(ValidatedDraft::new(&empty_label).is_err());
}

#[test]
fn an_initial_prompt_only_uses_a_reviewed_interactive_form() {
    // Verified from each vendor's own `--help`. A print or one-shot mode is
    // never used here: it would answer and exit, which is not the agent
    // experience the person opened.
    let prompt_form = |id: &str| {
        curated_agent(id)
            .expect(id)
            .prompt
            .map(|profile| profile.args.to_vec())
    };
    assert_eq!(prompt_form("droid"), Some(vec![PromptArg::Prompt]));
    // These document only non-interactive or TUI-only modes, so a first prompt is typed.
    assert_eq!(prompt_form("prime_agent"), None);
    assert_eq!(prompt_form("mistral_vibe"), None);
}

#[test]
fn a_prompt_is_placed_only_when_it_can_be_an_argument() {
    let droid = curated_agent("droid").expect("droid");
    assert_eq!(
        prompt_args(droid, "fix the retry ceiling").unwrap(),
        vec!["fix the retry ceiling"]
    );

    // A message that begins with a dash is an option to every parser, so it
    // is refused here and typed instead of silently setting a flag.
    assert!(prompt_args(droid, "--dangerously-skip-permissions").is_err());
    assert!(prompt_args(droid, "   ").is_err());
    assert!(prompt_args(droid, &"x".repeat(MAX_LAUNCH_PROMPT_BYTES + 1)).is_err());
    // An agent with no reviewed form never receives one by accident.
    let prime = curated_agent("prime_agent").expect("prime_agent");
    assert!(prompt_args(prime, "hello").is_err());

    assert!(launch_prompt_is_deliverable("hello"));
    assert!(!launch_prompt_is_deliverable("-p hello"));
    assert!(!launch_prompt_is_deliverable(""));
}

#[test]
fn managed_session_resume_profiles_use_reviewed_binaries_and_never_the_editor_launcher() {
    // `cursor` is the IDE launcher; the agent CLI is `cursor-agent`.
    let cursor = curated_types::managed_session_resume_profile("cursor").expect("cursor");
    assert_eq!(cursor.program_candidates, &["cursor-agent"]);
    for id in [
        "claude_code",
        "codex",
        "pi",
        "opencode",
        "copilot",
        "kimi_code",
        "grok_build",
        "antigravity",
        "antigravity_cli",
        "cursor",
        "muse_code",
        "hermes",
        "omp",
    ] {
        let profile = curated_types::managed_session_resume_profile(id).expect(id);
        assert!(!profile.program_candidates.is_empty(), "{id}");
        assert!(
            profile
                .args
                .iter()
                .any(|arg| matches!(arg, ResumeArg::SessionId | ResumeArg::SessionPath)),
            "{id}"
        );
    }
}

#[test]
fn draft_validation_keeps_shell_metacharacters_as_literal_tokens() {
    // Nothing interprets these, so they must survive verbatim rather than
    // being stripped or rejected: the agent may legitimately want them.
    let validated = ValidatedDraft::new(&draft("/bin/sh", &["--filter", "a && b"], &["--version"]))
        .expect("literal tokens are valid");
    assert_eq!(validated.launch_args, vec!["--filter", "a && b"]);
}

#[test]
fn a_one_shot_run_uses_only_a_reviewed_headless_form() {
    // Verified from each vendor's own `--help`; Exec never invents a flag.
    let form = |id: &str| {
        curated_agent(id)
            .expect(id)
            .headless
            .map(|profile| profile.args.to_vec())
    };
    assert_eq!(
        form("droid"),
        Some(vec![PromptArg::Literal("exec"), PromptArg::Prompt])
    );
    assert_eq!(
        form("mistral_vibe"),
        Some(vec![PromptArg::Literal("-p"), PromptArg::Prompt])
    );
    // No documented one-prompt mode is known, so it cannot write lessons.
    assert_eq!(form("prime_agent"), None);
}

#[test]
fn every_headless_form_places_the_prompt_exactly_once_and_never_first() {
    for descriptor in CURATED_TERMINAL_AGENTS {
        let Some(profile) = descriptor.headless else {
            continue;
        };
        let prompts = profile
            .args
            .iter()
            .filter(|arg| matches!(arg, PromptArg::Prompt))
            .count();
        assert_eq!(prompts, 1, "{} must place the prompt once", descriptor.id);
        // A literal always precedes it, so a prompt can never be read as the
        // program's own subcommand or flag.
        assert!(
            matches!(profile.args.first(), Some(PromptArg::Literal(_))),
            "{} must start with its documented flag",
            descriptor.id
        );
        for arg in profile.args {
            if let PromptArg::Literal(value) = arg {
                assert!(
                    !value.contains("yolo")
                        && !value.contains("skip-permissions")
                        && !value.contains("force")
                        && !value.contains("allow-all"),
                    "{} must not bypass the vendor's approvals: {value}",
                    descriptor.id
                );
            }
        }
    }
}

#[test]
fn a_headless_prompt_is_placed_only_when_it_can_be_an_argument() {
    let droid = curated_agent("droid").expect("droid");
    assert_eq!(
        headless_args(droid, "  write a lesson ").unwrap(),
        vec!["exec", "write a lesson"]
    );
    assert!(headless_args(droid, "--yolo").is_err());
    assert!(headless_args(droid, "   ").is_err());
    assert!(headless_args(droid, &"x".repeat(MAX_HEADLESS_PROMPT_BYTES + 1)).is_err());
    let no_headless = curated_agent("prime_agent").expect("prime");
    let error = headless_args(no_headless, "hello").unwrap_err();
    assert_eq!(error.code, "terminal_agent.no_headless_mode");
    assert!(headless_prompt_is_deliverable("hello"));
    assert!(!headless_prompt_is_deliverable("-p hello"));
}

#[test]
fn droid_is_not_advertised_as_a_lesson_writer_because_memory_refuses_to_save_it() {
    let store = Store::open_in_memory().expect("in-memory store opens");
    let catalog = TerminalAgentService::new().catalog(&store, "user").unwrap();
    let droid = catalog
        .items
        .iter()
        .find(|item| item.id == "terminal:curated:droid")
        .expect("droid is in the catalog");
    assert!(!droid.can_write_lessons);
}
