use super::*;

fn state(session: &str, destination: &str) -> CompanionState {
    CompanionState {
        session_state: session.into(),
        muted: false,
        destination: destination.into(),
        end_failed: false,
        call_error: None,
        call_error_kind: None,
        configuration_pending: false,
        configuration_error: None,
        agent: None,
        lesson: None,
        choices: Vec::new(),
        selected: None,
        agents: Vec::new(),
        models: Vec::new(),
        model: None,
        effort: None,
    }
}

#[test]
fn every_live_call_state_is_accepted() {
    for session in SESSION_STATES {
        assert!(state(session, "Tasks").validate().is_ok(), "{session}");
    }
}

#[test]
fn a_call_that_is_not_live_is_never_drawn() {
    for session in ["idle", "error", "", "LISTENING", "<script>"] {
        assert!(state(session, "Tasks").validate().is_err(), "{session}");
    }
}

#[test]
fn a_destination_must_be_short_plain_text() {
    assert!(state("listening", "vox - Codex").validate().is_ok());
    assert!(state("listening", "  ").validate().is_err());
    assert!(state("listening", &"a".repeat(81)).validate().is_err());
    assert!(state("listening", &"a".repeat(80)).validate().is_ok());
    assert!(state("listening", "line\nbreak").validate().is_err());
}

#[test]
fn unknown_fields_are_refused_on_the_wire() {
    let bad = r#"{"sessionState":"listening","muted":false,"destination":"Tasks","extra":1}"#;
    assert!(serde_json::from_str::<CompanionState>(bad).is_err());
    let good = r#"{"sessionState":"listening","muted":true,"destination":"Tasks"}"#;
    assert!(serde_json::from_str::<CompanionState>(good).unwrap().muted);
}

#[test]
fn only_the_pill_controls_are_actions() {
    for name in [
        "mute",
        "unmute",
        "end",
        "open_console",
        "stop_lesson",
        "retry_voice",
        "dismiss_error",
        "hold_error",
        "release_error",
    ] {
        assert!(serde_json::from_str::<CompanionAction>(&format!("\"{name}\"")).is_ok());
    }
    assert!(serde_json::from_str::<CompanionAction>("\"quit\"").is_err());
}

#[test]
fn error_state_is_accepted_when_explained_by_call_error() {
    let mut s = state("error", "Tasks");
    assert!(s.validate().is_err(), "error without call_error is refused");
    s.call_error = Some("No internet connection. Check your network and try again.".into());
    assert!(s.validate().is_ok());
    s.call_error = Some("line\nbreak".into());
    assert!(s.validate().is_err());
}

#[test]
fn the_store_keeps_the_last_state_and_position() {
    let store = CompanionStore::default();
    assert!(store.state().is_none() && store.position().is_none());
    store.set_state(Some(state("speaking", "Tasks")));
    store.remember_position((4, 5));
    assert_eq!(store.state().unwrap().session_state, "speaking");
    assert_eq!(store.position(), Some((4, 5)));
    store.set_state(None);
    assert!(store.state().is_none());
}

#[test]
fn a_position_saved_when_the_call_ends_is_the_start_of_the_next_run() {
    let dir = super::super::saved::scratch("restart");
    let first = CompanionStore::default();
    first.save_position();
    first.attach(&dir);
    assert_eq!(first.position(), None, "a first run has nothing to restore");
    first.remember_position((300, 200));
    assert!(
        !&dir.join(super::super::saved::FILE_NAME).exists(),
        "moving alone writes nothing"
    );
    first.save_position();

    let next_launch = CompanionStore::default();
    next_launch.attach(&dir);
    assert_eq!(next_launch.position(), Some((300, 200)));
}

#[test]
fn concurrent_saves_are_serialized_without_racing_on_the_staging_file() {
    let dir = super::super::saved::scratch("concurrent-save");
    let store = std::sync::Arc::new(CompanionStore::default());
    store.attach(&dir);
    store.remember_position((300, 200));

    let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
    let handles: Vec<_> = (0..8)
        .map(|i| {
            let store = store.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                for step in 0..20 {
                    store.remember_position((300 + i, 200 + step));
                    store.save_position();
                }
            })
        })
        .collect();
    for handle in handles {
        handle.join().unwrap();
    }

    let next_launch = CompanionStore::default();
    next_launch.attach(&dir);
    let (x, y) = next_launch
        .position()
        .expect("saved position should be readable");
    assert!((300..308).contains(&x) && (200..220).contains(&y));
    assert!(!dir.join("companion-position.json.tmp").exists());
}

#[test]
fn a_lesson_step_must_be_inside_its_lesson() {
    let with = |step, total| CompanionState {
        lesson: Some(LessonProgress { step, total }),
        ..state("speaking", "Tasks")
    };
    assert!(with(1, 1).validate().is_ok());
    assert!(with(3, 40).validate().is_ok());
    for (step, total) in [(0, 3), (4, 3), (1, 41), (0, 0)] {
        assert!(with(step, total).validate().is_err(), "{step} of {total}");
    }
    let wire = r#"{"sessionState":"speaking","muted":false,"destination":"Tasks","lesson":{"step":2,"total":5}}"#;
    assert_eq!(
        serde_json::from_str::<CompanionState>(wire).unwrap().lesson,
        Some(LessonProgress { step: 2, total: 5 })
    );
    let sneaky = r#"{"sessionState":"speaking","muted":false,"destination":"Tasks","lesson":{"step":2,"total":5,"x":1}}"#;
    assert!(serde_json::from_str::<CompanionState>(sneaky).is_err());
}

#[test]
fn end_failed_defaults_false_and_is_only_serialized_when_true() {
    let plain = r#"{"sessionState":"listening","muted":false,"destination":"Tasks"}"#;
    assert!(
        !serde_json::from_str::<CompanionState>(plain)
            .unwrap()
            .end_failed
    );
    assert!(!serde_json::to_string(&state("listening", "Tasks"))
        .unwrap()
        .contains("endFailed"));
    let failed = CompanionState {
        end_failed: true,
        ..state("listening", "Tasks")
    };
    assert!(serde_json::to_string(&failed)
        .unwrap()
        .contains("\"endFailed\":true"));
}

#[test]
fn configuration_feedback_round_trips_and_legacy_states_omit_it() {
    let old: CompanionState = serde_json::from_str(&format!("{{{BASE}}}")).unwrap();
    let plain = serde_json::to_value(old).unwrap();
    assert!(plain.get("configurationPending").is_none());
    assert!(plain.get("configurationError").is_none());
    for fields in [
        r#""configurationPending":true"#,
        r#""configurationError":"Connect the agent in Settings.""#,
    ] {
        let raw = format!("{{{BASE},{fields}}}");
        let state: CompanionState = serde_json::from_str(&raw).unwrap();
        assert!(state.validate().is_ok());
        assert_eq!(
            serde_json::to_value(state).unwrap(),
            serde_json::from_str::<serde_json::Value>(&raw).unwrap()
        );
    }
}

#[test]
fn configuration_error_is_bounded_control_free_unicode_text() {
    for (error, valid) in [
        ("😀".repeat(240), true),
        ("😀".repeat(241), false),
        ("".into(), false),
        ("  ".into(), false),
        ("line\nbreak".into(), false),
        ("agent\u{0085}error".into(), false),
    ] {
        let mut raw: serde_json::Value = serde_json::from_str(&format!("{{{BASE}}}")).unwrap();
        raw["configurationError"] = serde_json::Value::String(error);
        let state: CompanionState = serde_json::from_value(raw).unwrap();
        assert_eq!(state.validate().is_ok(), valid);
    }
}

const BASE: &str = r#""sessionState":"listening","muted":false,"destination":"Tasks""#;

#[test]
fn agent_is_optional_round_trips_and_is_omitted_when_absent() {
    let old: CompanionState = serde_json::from_str(&format!("{{{BASE}}}")).unwrap();
    assert!(old.agent.is_none());
    assert!(serde_json::to_value(&old).unwrap().get("agent").is_none());
    let raw = format!(
        r#"{{{BASE},"agent":{{"harnessId":"codex","harnessName":"Codex","modelId":"gpt-5","modelName":"GPT-5"}}}}"#
    );
    let with: CompanionState = serde_json::from_str(&raw).unwrap();
    assert!(with.validate().is_ok());
    assert_eq!(
        serde_json::to_value(&with).unwrap()["agent"]["modelId"],
        "gpt-5"
    );
    let harness_only = format!(r#"{{{BASE},"agent":{{"harnessId":"pi","harnessName":"Pi"}}}}"#);
    let parsed: CompanionState = serde_json::from_str(&harness_only).unwrap();
    assert!(parsed.validate().is_ok());
}

#[test]
fn agent_unknown_fields_and_bad_text_are_refused() {
    let unknown = format!(r#"{{{BASE},"agent":{{"harnessId":"a","harnessName":"A","extra":1}}}}"#);
    assert!(serde_json::from_str::<CompanionState>(&unknown).is_err());
    let mut s = state("listening", "Tasks");
    let agent = |id: &str, name: &str, model: Option<(&str, &str)>| AgentIdentity {
        harness_id: id.into(),
        harness_name: name.into(),
        model_id: model.map(|m| m.0.into()),
        model_name: model.map(|m| m.1.into()),
    };
    s.agent = Some(agent("codex", "Codex", None));
    assert!(s.validate().is_ok());
    s.agent = Some(agent("", "Codex", None));
    assert!(s.validate().is_err());
    s.agent = Some(agent("codex", &"a".repeat(81), None));
    assert!(s.validate().is_err());
    s.agent = Some(agent("codex", "Co\ndex", None));
    assert!(s.validate().is_err());
    s.agent = Some(agent("codex", "Codex", Some(("m", " "))));
    assert!(s.validate().is_err());
    let mut half = agent("codex", "Codex", None);
    half.model_id = Some("m".into());
    s.agent = Some(half);
    assert!(s.validate().is_err());
}

#[test]
fn a_call_error_kind_needs_a_call_error_and_unknown_kinds_are_refused() {
    let mut s = state("error", "Tasks");
    s.call_error = Some("Voice has not been configured yet.".into());
    s.call_error_kind = Some(CallErrorKind::VoiceNotConfigured);
    assert!(s.validate().is_ok());
    let wire = serde_json::to_value(&s).unwrap();
    assert_eq!(wire["callErrorKind"], "voice_not_configured");
    let mut wire = wire;
    wire["callErrorKind"] = "dictation_settings_syncing".into();
    let decoded: CompanionState = serde_json::from_value(wire).unwrap();
    assert!(decoded.validate().is_ok());
    assert_eq!(
        decoded.call_error_kind,
        Some(CallErrorKind::DictationSettingsSyncing)
    );

    let mut orphan = state("listening", "Tasks");
    orphan.call_error_kind = Some(CallErrorKind::VoiceNotConfigured);
    assert!(
        orphan.validate().is_err(),
        "a kind without an error is refused"
    );

    let bad = r#"{"sessionState":"error","muted":false,"destination":"Tasks","callError":"x","callErrorKind":"anything_else"}"#;
    assert!(serde_json::from_str::<CompanionState>(bad).is_err());
}
