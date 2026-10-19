use super::*;

/// A row has to be tellable apart from the row above it. This is the
/// difference between a list and a wall of "Codex session".
#[test]
fn an_untitled_session_is_named_by_its_own_identity() {
    assert_eq!(
        fallback_title("Codex", "01a07bc0-1ee2-7cc2-b263-42a4ca3d31dd"),
        "Codex 01a07bc01ee2"
    );
    assert_ne!(
        fallback_title("Codex", "01a07bc0-1ee2-7cc2"),
        fallback_title("Codex", "01a07bb4-a5ec-7f92"),
        "two sessions must not share a name"
    );
    // Sessions created in the same burst share a time-ordered prefix, so
    // the name must reach past it to tell them apart.
    assert_ne!(
        fallback_title("Codex", "01a07c87-5867-7cd1-aaef-68ad3eb47187"),
        fallback_title("Codex", "01a07c87-45c0-77e0-a94e-dd87366d406f"),
        "same-burst sessions must not share a name"
    );
    // Separators are not identity, so they do not eat the budget.
    assert_eq!(fallback_title("Pi", "--01-a0-7b"), "Pi 01a07b");
    // A provider that recorded an unusable id still gets something sayable.
    assert_eq!(fallback_title("Copilot", "///"), "Copilot session");
}

/// The renderer reads these keys by name, and TypeScript cannot check the
/// name against Rust. Nothing else proves the two sides agree.
///
/// This is not hypothetical. Struct-variant fields need their own rename
/// rule, or a Rust snake-case field silently drifts from the renderer.
#[test]
fn a_resume_outcome_serializes_the_keys_the_renderer_reads() {
    let terminal = serde_json::to_value(AgentSessionResumeOutcome::Terminal {
        ticket_id: "at_1".into(),
        thread_id: "thread-1".into(),
        title: "Fix the layout".into(),
        agent_id: "antigravity".into(),
        agent_name: "Antigravity".into(),
        icon: "antigravity".into(),
    })
    .expect("terminal serializes");
    assert_eq!(terminal["kind"], "terminal");
    assert_eq!(terminal["ticketId"], "at_1");
    assert_eq!(terminal["agentName"], "Antigravity");
    assert!(terminal.get("ticket_id").is_none());

    let page = serde_json::to_value(AgentSessionCatalogPage {
        repository_id: "repository-1".into(),
        generation: 1,
        status: CatalogStatus::Ready,
        rows: vec![AgentSessionSummary {
            id: "as_1".into(),
            origin: RowOrigin::Exec,
            experience: AgentExperience::Managed,
            agent_id: "codex".into(),
            title: "Fix the layout".into(),
            updated_at: 1,
            resume: ResumeAvailability::Available,
            resume_reason: None,
            working_copy_label: None,
            can_continue: true,
            stale: false,
        }],
        coverage: vec![IntegrationCoverage {
            integration_id: "codex".into(),
            display_name: "Codex".into(),
            state: CoverageState::Ready,
            records_examined: 1,
            records_admitted: 1,
            records_omitted: 0,
            stale: false,
        }],
        next_cursor: None,
        updated_at: Some(1),
        reason: None,
        total: 1,
    })
    .expect("page serializes");
    assert_eq!(page["repositoryId"], "repository-1");
    assert_eq!(page["rows"][0]["agentId"], "codex");
    assert_eq!(page["rows"][0]["canContinue"], true);
    assert_eq!(page["rows"][0]["workingCopyLabel"], serde_json::Value::Null);

    let continued = serde_json::to_value(AgentSessionContinueOutcome::Managed {
        harness_id: "codex".into(),
        ticket_id: "ac_1".into(),
        display_text: "Continuing".into(),
    })
    .expect("continuation serializes");
    assert_eq!(continued["kind"], "managed");
    assert_eq!(continued["harnessId"], "codex");
    assert_eq!(continued["ticketId"], "ac_1");
    assert_eq!(continued["displayText"], "Continuing");

    let terminal_continuation = serde_json::to_value(AgentSessionContinueOutcome::Terminal {
        agent_id: "terminal:curated:antigravity".into(),
        agent_name: "Antigravity".into(),
        icon: "antigravity".into(),
        ticket_id: "ac_2".into(),
    })
    .expect("terminal continuation serializes");
    assert_eq!(terminal_continuation["kind"], "terminal");
    assert_eq!(
        terminal_continuation["agentId"],
        "terminal:curated:antigravity"
    );
    assert_eq!(terminal_continuation["agentName"], "Antigravity");
    assert_eq!(terminal_continuation["ticketId"], "ac_2");
}

#[test]
fn sanitize_strips_control_and_bidi_characters() {
    let hostile = "safe\u{202E}drowssap\u{0007}\nmore";
    let cleaned = sanitize_display_text(hostile).expect("text remains");
    assert!(!cleaned.contains('\u{202E}'));
    assert!(!cleaned.contains('\n'));
    assert!(!cleaned.contains('\u{0007}'));
    assert!(cleaned.starts_with("safe"));
}

#[test]
fn sanitize_caps_length_and_marks_truncation() {
    let long = "x".repeat(MAX_TITLE_CHARS * 3);
    let cleaned = sanitize_display_text(&long).expect("text remains");
    assert_eq!(cleaned.chars().count(), MAX_TITLE_CHARS + 1);
    assert!(cleaned.ends_with('\u{2026}'));
}

#[test]
fn sanitize_rejects_text_with_nothing_left() {
    assert!(sanitize_display_text("\u{200B}\u{0000}   ").is_none());
}
