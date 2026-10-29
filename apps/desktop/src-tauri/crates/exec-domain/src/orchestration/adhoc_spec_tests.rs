use serde_json::{json, Value};

use super::adhoc_spec::{parse, AgentChoice, SpecError};
use crate::store::orchestration::MutationCapability;

fn minimal() -> Value {
    json!({ "instructions": "Profile the parser.", "agent": "codex" })
}

fn with(field: &str, value: Value) -> Value {
    let mut spec = minimal();
    spec[field] = value;
    spec
}

fn field_of(spec: &Value) -> String {
    parse(spec).unwrap_err().field
}

#[test]
fn a_minimal_spec_takes_the_defaults() {
    let spec = parse(&minimal()).unwrap();
    assert_eq!(spec.instructions, "Profile the parser.");
    assert_eq!(
        spec.primary,
        AgentChoice {
            agent: "codex".into(),
            model: None,
            effort: None
        }
    );
    assert_eq!(
        (spec.mutation, spec.can_delegate, spec.fallback),
        (None, false, None)
    );
    assert_eq!((spec.label, spec.summary), (None, None));
}

#[test]
fn a_full_spec_keeps_every_field() {
    let spec = parse(&json!({
        "label": "SIMD optimizer", "summary": "Faster parser",
        "instructions": "Line one\n\tline two", "agent": "codex", "model": "gpt-5",
        "effort": "high", "mutation": "mutating", "canDelegate": true,
        "fallback": { "agent": "claude_code" }
    }))
    .unwrap();
    assert_eq!(spec.label.as_deref(), Some("SIMD optimizer"));
    assert_eq!(spec.mutation, Some(MutationCapability::Mutating));
    assert!(spec.can_delegate);
    assert_eq!(spec.fallback.unwrap().agent, "claude_code");
    assert_eq!(spec.primary.effort.as_deref(), Some("high"));
}

#[test]
fn required_fields_are_required() {
    assert_eq!(field_of(&json!({ "agent": "codex" })), "instructions");
    assert_eq!(field_of(&json!({ "instructions": "x" })), "agent");
    assert_eq!(field_of(&json!("text")), "spec");
}

#[test]
fn unknown_fields_are_refused_by_name() {
    for name in ["skill", "planner", "path", "env", "cwd"] {
        assert_eq!(field_of(&with(name, json!("x"))), name);
    }
    assert_eq!(
        field_of(&with("fallback", json!({ "agent": "pi", "path": "/x" }))),
        "fallback.path"
    );
}

#[test]
fn text_fields_are_bounded_and_clean() {
    let long = |n: usize| json!("x".repeat(n));
    assert_eq!(field_of(&with("label", long(61))), "label");
    assert!(parse(&with("label", long(60))).is_ok());
    assert_eq!(field_of(&with("label", json!(""))), "label");
    assert_eq!(field_of(&with("label", json!("a\nb"))), "label");
    assert_eq!(field_of(&with("summary", long(241))), "summary");
    assert_eq!(field_of(&with("instructions", long(4001))), "instructions");
    assert!(parse(&with("instructions", long(4000))).is_ok());
    assert_eq!(
        field_of(&with("instructions", json!("bell\u{7}"))),
        "instructions"
    );
    assert_eq!(
        field_of(&with("instructions", json!("cr\r"))),
        "instructions"
    );
    assert_eq!(field_of(&with("agent", json!(7))), "agent");
    assert_eq!(field_of(&with("model", json!(""))), "model");
}

#[test]
fn flags_and_modes_have_exact_types() {
    assert_eq!(field_of(&with("mutation", json!("write"))), "mutation");
    assert_eq!(field_of(&with("mutation", json!(true))), "mutation");
    assert_eq!(field_of(&with("canDelegate", json!("yes"))), "canDelegate");
    assert_eq!(field_of(&with("fallback", json!("pi"))), "fallback");
}

#[test]
fn a_fallback_must_differ_from_the_primary() {
    let same = with("fallback", json!({ "agent": "codex" }));
    assert_eq!(
        parse(&same),
        Err(SpecError {
            field: "fallback".into()
        })
    );
    assert_eq!(
        field_of(&with("fallback", json!({ "model": "m" }))),
        "fallback.agent"
    );
    let other_model = with("fallback", json!({ "agent": "codex", "model": "gpt-5" }));
    assert!(parse(&other_model).is_ok());
}
