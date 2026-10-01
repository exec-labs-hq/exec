//! Fingerprints and ids: the exact-copy rule and idempotent identifiers.

use exec_memoryd::fingerprint::*;
use serde_json::json;

#[test]
fn case_spacing_and_punctuation_variants_match() {
    let a = memory_fingerprint("Use pnpm, not npm!", &["Run  pnpm install.".to_string()]);
    let b = memory_fingerprint("use  PNPM not npm", &["run pnpm install".to_string()]);
    assert_eq!(a, b);
    assert_eq!(normalize("Use pnpm, not npm!"), "use pnpm not npm");
    assert_eq!(
        normalize("  ﬁne   ｆｕｌｌ "),
        "fine full",
        "NFKC folds ligatures and fullwidth"
    );
}

#[test]
fn one_changed_word_differs() {
    let a = memory_fingerprint("Use pnpm", &["Run pnpm install.".to_string()]);
    let b = memory_fingerprint("Use pnpm", &["Run npm install.".to_string()]);
    assert_ne!(a, b);
    assert_ne!(line_fingerprint("pnpm"), line_fingerprint("npm"));
}

#[test]
fn ids_are_deterministic_and_unambiguous() {
    assert_eq!(id_for("cand", &["a", "b"]), id_for("cand", &["a", "b"]));
    assert_ne!(id_for("cand", &["ab", "c"]), id_for("cand", &["a", "bc"]));
    assert!(id_for("cand", &["x"]).starts_with("cand_"));
    assert_eq!(id_for("cand", &["x"]).len(), "cand_".len() + 32);
}

#[test]
fn event_fingerprint_modes_share_and_never_collide() {
    let hook = event_fingerprint(
        "s1",
        "Tool.Run",
        Some("npm test"),
        Some("call_9"),
        "hook body at 10:00",
    );
    let otel = event_fingerprint(
        "s1",
        " tool.run ",
        Some("npm test"),
        Some("call_9"),
        "different body at 10:05",
    );
    assert_eq!(hook, otel, "one real action, two reports");
    let content = event_fingerprint("s1", "x", None, None, "npm test");
    let call_like = event_fingerprint("s1", "x", Some("npm test"), Some("npm test"), "");
    assert_ne!(content, call_like);
}

#[test]
fn chat_fingerprint_follows_event_order_and_revisions() {
    let a = chat_fingerprint(&[("k1".into(), "r1".into()), ("k2".into(), "r1".into())]);
    let b = chat_fingerprint(&[("k1".into(), "r1".into()), ("k2".into(), "r2".into())]);
    assert_ne!(a, b);
    assert_eq!(
        a,
        chat_fingerprint(&[("k1".into(), "r1".into()), ("k2".into(), "r1".into())])
    );
}

#[test]
fn canonical_json_ignores_key_order() {
    let a = json!({"b": 1, "a": {"y": [1, 2], "x": null}});
    let b = json!({"a": {"x": null, "y": [1, 2]}, "b": 1});
    assert_eq!(canonical_json(&a), canonical_json(&b));
    assert_eq!(canonical_json(&a), r#"{"a":{"x":null,"y":[1,2]},"b":1}"#);
}
