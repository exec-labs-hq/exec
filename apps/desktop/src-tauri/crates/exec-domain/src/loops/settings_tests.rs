use super::*;

#[test]
fn defaults_plan_and_clean_up_and_choose_no_agent() {
    let settings = LoopSettings::default();
    assert_eq!(settings.plan_policy, PlanPolicy::Agent);
    assert!(settings.delete_workspace_on_achieved && settings.harness_id.is_none());
    assert!(settings.validate().is_ok());
}

#[test]
fn a_model_needs_an_agent_and_ids_and_effort_are_bounded() {
    let mut settings = LoopSettings {
        model_id: Some("gpt".into()),
        ..LoopSettings::default()
    };
    assert!(settings.validate().is_err(), "a model without an agent");
    settings.harness_id = Some("codex".into());
    assert!(settings.validate().is_ok());
    settings.effort = Some("ludicrous".into());
    assert!(settings.validate().is_err());
    settings.effort = Some("high".into());
    settings.harness_id = Some(" ".into());
    assert!(settings.validate().is_err());
    settings.harness_id = Some("x".repeat(129));
    assert!(settings.validate().is_err());
}

#[test]
fn the_wire_form_is_strict_and_defaults_what_is_missing() {
    let parsed: LoopSettings = serde_json::from_str(r#"{"harnessId":"codex"}"#).unwrap();
    assert_eq!(parsed.harness_id.as_deref(), Some("codex"));
    assert!(parsed.delete_workspace_on_achieved);
    assert!(serde_json::from_str::<LoopSettings>(r#"{"surprise":1}"#).is_err());
    assert_eq!(PlanPolicy::parse("agent"), Some(PlanPolicy::Agent));
    assert_eq!(PauseSource::parse("robot"), None);
}

#[test]
fn sandbox_isolation_normalizes_default_profile_and_validates_characters() {
    let parsed: LoopSettings =
        serde_json::from_str(r#"{"harnessId":"codex","isolationMode":"sandbox_per_run"}"#).unwrap();
    assert_eq!(parsed.isolation_mode, IsolationMode::SandboxPerRun);
    assert_eq!(parsed.sandbox_profile.as_deref(), Some("ubuntu-24.04-v1"));
    assert!(parsed.validate().is_ok());
    for bad in ["", "bad/slash", "space here", &"x".repeat(65)] {
        let invalid = LoopSettings {
            sandbox_profile: Some(bad.to_string()),
            ..parsed.clone()
        };
        assert!(invalid.validate().is_err(), "{bad}");
    }
    assert_eq!(
        IsolationMode::parse("sandbox_per_run"),
        Some(IsolationMode::SandboxPerRun)
    );
    assert_eq!(IsolationMode::parse("docker"), None);
}
