use super::*;

fn spec() -> AgentStartSpec {
    AgentStartSpec {
        repository_id: "repo-1".into(),
        workspace: Workspace::New {
            title: "Nightly - Oct 5, 07:00".into(),
        },
        harness_id: "codex".into(),
        model_id: Some("gpt".into()),
        effort: Some("high".into()),
        prompt: "Keep CI green.".into(),
        planning_request: Some("Keep CI green.".into()),
        requires: vec!["exec_mcp".into(), "skill:exec-loops-guide".into()],
        tags: vec!["loop:l1".into(), "run:r1".into()],
        isolation: None,
    }
}

#[test]
fn the_same_meaning_has_one_spelling_and_one_digest() {
    let first = spec().freeze().unwrap();
    let again = spec().freeze().unwrap();
    assert_eq!(first, again);
    assert_eq!(first.sha256.len(), 64);
    assert!(
        !first.json.contains(' ') || first.json.contains("Nightly - Oct"),
        "no layout whitespace"
    );
    let keys: Vec<&str> = [
        "effort",
        "harnessId",
        "modelId",
        "planningRequest",
        "prompt",
        "repositoryId",
        "requires",
        "tags",
        "workspace",
    ]
    .to_vec();
    let positions: Vec<usize> = keys
        .iter()
        .map(|key| first.json.find(&format!("\"{key}\"")).unwrap())
        .collect();
    assert!(
        positions.windows(2).all(|pair| pair[0] < pair[1]),
        "keys are sorted: {}",
        first.json
    );
}

#[test]
fn a_different_meaning_has_a_different_digest() {
    let mut other = spec();
    other.prompt = "Keep CI red.".into();
    assert_ne!(
        spec().freeze().unwrap().sha256,
        other.freeze().unwrap().sha256
    );
}

#[test]
fn a_frozen_spec_parses_back_to_the_same_spec() {
    let frozen = spec().freeze().unwrap();
    assert_eq!(FrozenSpec::parse(&frozen.json).unwrap(), spec());
}

#[test]
fn existing_workspaces_name_a_thread() {
    let mut existing = spec();
    existing.workspace = Workspace::Existing {
        thread_id: "l0123456789a".into(),
    };
    existing.validate().unwrap();
    let json = existing.canonical_json().unwrap();
    assert!(
        json.contains(r#""workspace":{"mode":"existing","threadId":"l0123456789a"}"#),
        "{json}"
    );
}

#[test]
fn what_is_unbounded_or_unknown_is_refused() {
    let invalid = |change: &dyn Fn(&mut AgentStartSpec)| {
        let mut bad = spec();
        change(&mut bad);
        assert_eq!(bad.validate(), Err(SpecError::Invalid));
    };
    invalid(&|bad| bad.prompt = " ".into());
    invalid(&|bad| bad.harness_id = String::new());
    invalid(&|bad| bad.requires = vec!["root".into()]);
    invalid(&|bad| bad.requires = vec!["skill:".into()]);
    invalid(&|bad| bad.tags = vec!["a,b".into()]);
    invalid(&|bad| bad.tags = vec!["t".into(); 9]);
    invalid(&|bad| {
        bad.workspace = Workspace::New {
            title: String::new(),
        }
    });
    invalid(&|bad| bad.model_id = Some(String::new()));
}

#[test]
fn an_oversized_spec_is_too_large_not_truncated() {
    let mut big = spec();
    big.prompt = "x".repeat(30_000);
    big.planning_request = Some("y".repeat(30_000));
    assert_eq!(big.validate(), Err(SpecError::TooLarge));
}

#[test]
fn unknown_fields_are_refused_on_the_wire() {
    let frozen = spec().freeze().unwrap();
    let with_extra = frozen.json.replacen('{', r#"{"surprise":1,"#, 1);
    assert!(FrozenSpec::parse(&with_extra).is_err());
}

#[test]
fn the_derived_thread_and_conversation_ids_are_stable_and_safe() {
    let thread = thread_id_for_key("loop-run:r1:1");
    assert_eq!(thread, thread_id_for_key("loop-run:r1:1"));
    assert_ne!(thread, thread_id_for_key("loop-run:r1:2"));
    assert_eq!(thread.len(), 12);
    assert!(thread.starts_with('l') && thread.chars().skip(1).all(|c| c.is_ascii_hexdigit()));
    let conversation = conversation_id_for_key("loop-run:r1:1");
    assert!(conversation.starts_with('c') && conversation.len() == 25);
}
#[test]
fn absent_isolation_keeps_byte_identical_frozen_json_and_digest() {
    let legacy_json = r#"{"effort":"high","harnessId":"codex","modelId":"gpt","planningRequest":"Keep CI green.","prompt":"Keep CI green.","repositoryId":"repo-1","requires":["exec_mcp","skill:exec-loops-guide"],"tags":["loop:l1","run:r1"],"workspace":{"mode":"new","title":"Nightly - Oct 5, 07:00"}}"#;
    let frozen = spec().freeze().unwrap();
    assert_eq!(frozen.json, legacy_json);
    let parsed = AgentStartSpec::from_json(legacy_json).unwrap();
    assert_eq!(parsed.isolation, None);
    assert_eq!(parsed.freeze().unwrap().sha256, frozen.sha256);
}

#[test]
fn sandbox_isolation_and_requires_round_trip_and_reject_invalid_profiles() {
    let mut isolated = spec();
    isolated.requires.push("sandbox:ubuntu-24.04-v1".into());
    isolated.isolation = Some(RunIsolationSpec {
        mode: IsolationMode::SandboxPerRun,
        profile: "ubuntu-24.04-v1".into(),
        run_id: Some("run-1".into()),
    });
    let frozen = isolated.freeze().unwrap();
    assert_ne!(frozen.sha256, spec().freeze().unwrap().sha256);
    assert_eq!(FrozenSpec::parse(&frozen.json).unwrap(), isolated);

    let mut plain_sandbox = spec();
    plain_sandbox.requires.push("sandbox".into());
    assert!(plain_sandbox.validate().is_ok());

    let mut bad_req = spec();
    bad_req.requires.push("sandbox:bad/slash".into());
    assert_eq!(bad_req.validate(), Err(SpecError::Invalid));

    let mut bad_iso = isolated;
    bad_iso.isolation.as_mut().unwrap().profile = String::new();
    assert_eq!(bad_iso.validate(), Err(SpecError::Invalid));
}
