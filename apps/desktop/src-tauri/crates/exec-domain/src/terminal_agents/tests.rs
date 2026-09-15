use super::*;

#[test]
fn id_grammar_accepts_only_the_three_shapes() {
    assert_eq!(
        AgentId::parse("terminal:curated:copilot").unwrap(),
        AgentId::CuratedTerminal("copilot".into())
    );
    assert_eq!(
        AgentId::parse("chat:codex").unwrap(),
        AgentId::Chat("codex".into())
    );
    assert!(AgentId::parse("terminal:custom:abc123").is_ok());

    for hostile in [
        "",
        "copilot",
        "terminal:copilot",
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
    let id = curated_qualified_id("copilot");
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
    assert_eq!(
        prompt_form("antigravity"),
        Some(vec![
            PromptArg::Literal("--prompt-interactive"),
            PromptArg::Prompt
        ])
    );
    assert_eq!(prompt_form("droid"), Some(vec![PromptArg::Prompt]));
    assert_eq!(prompt_form("command_code"), Some(vec![PromptArg::Prompt]));
    // Both document only non-interactive prompt modes, so both are typed.
    assert_eq!(prompt_form("kimi_code"), None);
    assert_eq!(prompt_form("hermes"), None);
}

#[test]
fn a_prompt_is_placed_only_when_it_can_be_an_argument() {
    let antigravity = curated_agent("antigravity").expect("antigravity");
    assert_eq!(
        prompt_args(antigravity, "fix the retry ceiling").unwrap(),
        vec!["--prompt-interactive", "fix the retry ceiling"]
    );

    // A message that begins with a dash is an option to every parser, so it
    // is refused here and typed instead of silently setting a flag.
    assert!(prompt_args(antigravity, "--dangerously-skip-permissions").is_err());
    assert!(prompt_args(antigravity, "   ").is_err());
    assert!(prompt_args(antigravity, &"x".repeat(MAX_LAUNCH_PROMPT_BYTES + 1)).is_err());
    // An agent with no reviewed form never receives one by accident.
    assert!(prompt_args(curated_agent("kimi_code").expect("kimi"), "hello").is_err());

    assert!(launch_prompt_is_deliverable("hello"));
    assert!(!launch_prompt_is_deliverable("-p hello"));
    assert!(!launch_prompt_is_deliverable(""));
}

#[test]
fn a_terminal_agent_is_never_the_editor_launcher() {
    // `cursor` is the IDE launcher; the agent CLI is `cursor-agent`.
    let cursor = curated_agent("cursor").expect("cursor");
    assert_eq!(cursor.program_candidates, &["cursor-agent"]);
}

#[test]
fn draft_validation_keeps_shell_metacharacters_as_literal_tokens() {
    // Nothing interprets these, so they must survive verbatim rather than
    // being stripped or rejected: the agent may legitimately want them.
    let validated = ValidatedDraft::new(&draft("/bin/sh", &["--filter", "a && b"], &["--version"]))
        .expect("literal tokens are valid");
    assert_eq!(validated.launch_args, vec!["--filter", "a && b"]);
}
