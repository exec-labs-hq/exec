use serde_json::json;

use super::message::{MessageKind, Outcome};
use super::outgoing::{validate, Outgoing};

fn status() -> Outgoing {
    Outgoing {
        to: "parent".into(),
        kind: MessageKind::Status,
        text: "halfway".into(),
        re: None,
        interrupt: false,
        artifacts: vec![],
        outcome: None,
        metrics: None,
        key: "k1".into(),
    }
}

fn field(outgoing: &Outgoing) -> String {
    validate(outgoing).unwrap_err().details["field"]
        .as_str()
        .unwrap()
        .to_string()
}

#[test]
fn a_plain_status_encodes_empty_optionals() {
    let encoded = validate(&status()).unwrap();
    assert_eq!(encoded.artifacts_json, "[]");
    assert_eq!(encoded.metrics_json, None);
}

#[test]
fn text_and_key_are_bounded() {
    for (text, key, bad) in [
        ("", "k", "text"),
        (&"x".repeat(4001), "k", "text"),
        ("ok", "", "key"),
        ("ok", &"k".repeat(129), "key"),
        ("ok", "has space", "key"),
    ] {
        let outgoing = Outgoing {
            text: text.into(),
            key: key.into(),
            ..status()
        };
        assert_eq!(field(&outgoing), bad);
    }
    let longest = Outgoing {
        text: "x".repeat(4000),
        ..status()
    };
    assert!(validate(&longest).is_ok());
}

#[test]
fn a_result_needs_an_outcome_and_nothing_else_has_one() {
    let result = Outgoing {
        kind: MessageKind::Result,
        ..status()
    };
    assert_eq!(field(&result), "outcome");
    let ok = Outgoing {
        outcome: Some(Outcome::Ok),
        ..result
    };
    assert!(validate(&ok).is_ok());
    let stray = Outgoing {
        outcome: Some(Outcome::Ok),
        ..status()
    };
    assert_eq!(field(&stray), "outcome");
}

#[test]
fn metrics_are_flat_small_and_only_on_a_result() {
    let result = |metrics| Outgoing {
        kind: MessageKind::Result,
        outcome: Some(Outcome::Ok),
        metrics: Some(metrics),
        ..status()
    };
    let good = validate(&result(json!({ "p99_ms": 1.4, "ok": true, "tag": "a" }))).unwrap();
    assert_eq!(
        good.metrics_json.as_deref(),
        Some(r#"{"ok":true,"p99_ms":1.4,"tag":"a"}"#)
    );
    for bad in [
        json!([1]),
        json!({ "nested": { "a": 1 } }),
        json!({ "n": null }),
    ] {
        assert_eq!(field(&result(bad)), "metrics");
    }
    let many: serde_json::Map<String, _> = (0..33).map(|i| (format!("k{i}"), json!(i))).collect();
    assert_eq!(field(&result(json!(many))), "metrics");
    assert_eq!(
        field(&result(json!({ "big": "x".repeat(4100) }))),
        "metrics"
    );
    let stray = Outgoing {
        metrics: Some(json!({})),
        ..status()
    };
    assert_eq!(field(&stray), "metrics");
}

#[test]
fn only_an_answer_names_what_it_answers() {
    let answer = Outgoing {
        kind: MessageKind::Answer,
        ..status()
    };
    assert_eq!(field(&answer), "re");
    let named = Outgoing {
        re: Some("msg_1".into()),
        ..answer
    };
    assert!(validate(&named).is_ok());
    let stray = Outgoing {
        re: Some("msg_1".into()),
        ..status()
    };
    assert_eq!(field(&stray), "re");
}

#[test]
fn artifacts_are_few_short_and_clean() {
    let with = |artifacts: Vec<String>| Outgoing {
        artifacts,
        ..status()
    };
    assert!(validate(&with(vec!["a".into(); 8])).is_ok());
    for bad in [
        vec!["a".to_string(); 9],
        vec!["".to_string()],
        vec!["x".repeat(257)],
        vec!["a\nb".to_string()],
    ] {
        assert_eq!(field(&with(bad)), "artifacts");
    }
}
