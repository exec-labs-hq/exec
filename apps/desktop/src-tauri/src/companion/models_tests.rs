use super::*;

fn rung(id: &str) -> EffortChoice {
    EffortChoice {
        id: id.into(),
        name: id.into(),
    }
}

fn model(id: &str, efforts: &[&str]) -> ModelChoice {
    ModelChoice {
        id: id.into(),
        name: "Sonnet".into(),
        is_default: false,
        efforts: efforts.iter().map(|id| rung(id)).collect(),
    }
}

#[test]
fn no_models_and_nothing_selected_means_no_picker() {
    assert!(validate(&[], None, None).is_ok());
}

#[test]
fn a_listed_model_and_one_of_its_efforts_are_accepted() {
    let list = [model("m1", &["low", "high"]), model("m2", &[])];
    assert!(validate(&list, Some("m1"), Some("high")).is_ok());
    assert!(validate(&list, Some("m2"), None).is_ok());
    assert!(validate(&list, None, None).is_ok());
}

#[test]
fn a_current_model_that_is_not_listed_is_refused() {
    assert!(validate(&[model("m1", &[])], Some("m2"), None).is_err());
    assert!(validate(&[], Some("m1"), None).is_err());
}

#[test]
fn an_effort_the_current_model_does_not_offer_is_refused() {
    let list = [model("m1", &["low"]), model("m2", &["high"])];
    assert!(validate(&list, Some("m1"), Some("high")).is_err());
    assert!(validate(&list, None, Some("low")).is_err());
    assert!(validate(&[model("m1", &[])], Some("m1"), Some("low")).is_err());
}

#[test]
fn text_must_be_short_plain_text_everywhere() {
    let edits: [fn(&mut ModelChoice); 4] = [
        |m| m.id = String::new(),
        |m| m.name = "  ".into(),
        |m| m.name = "two\nlines".into(),
        |m| m.efforts = vec![rung("bad\0id")],
    ];
    for edit in edits {
        let mut bad = model("m1", &[]);
        edit(&mut bad);
        assert!(validate(&[bad], None, None).is_err());
    }
}

#[test]
fn repeated_ids_are_refused_because_a_pick_would_be_ambiguous() {
    assert!(validate(&[model("m1", &[]), model("m1", &[])], None, None).is_err());
    assert!(validate(&[model("m1", &["low", "low"])], None, None).is_err());
}

#[test]
fn the_lists_are_bounded() {
    let many = |count: usize| -> Vec<ModelChoice> {
        (0..count).map(|n| model(&format!("m{n}"), &[])).collect()
    };
    assert!(validate(&many(MAX_MODELS), None, None).is_ok());
    assert!(validate(&many(MAX_MODELS + 1), None, None).is_err());
    let rungs: Vec<String> = (0..=MAX_EFFORTS).map(|n| format!("r{n}")).collect();
    let refs: Vec<&str> = rungs.iter().map(String::as_str).collect();
    assert!(validate(&[model("m1", &refs[..MAX_EFFORTS])], None, None).is_ok());
    assert!(validate(&[model("m1", &refs)], None, None).is_err());
}

#[test]
fn unknown_fields_are_refused_on_the_wire() {
    let raw = r#"{"id":"a","name":"b","x":1}"#;
    assert!(serde_json::from_str::<ModelChoice>(raw).is_err());
    let old = r#"{"id":"a","name":"b","group":"c","harnessId":"d"}"#;
    assert!(serde_json::from_str::<ModelChoice>(old).is_err());
    let ok: ModelChoice = serde_json::from_str(r#"{"id":"a","name":"b"}"#).unwrap();
    assert!(ok.efforts.is_empty() && !ok.is_default);
    let default: ModelChoice =
        serde_json::from_str(r#"{"id":"a","name":"b","isDefault":true}"#).unwrap();
    assert!(default.is_default);
    assert!(serde_json::to_value(&ok)
        .unwrap()
        .get("isDefault")
        .is_none());
}
