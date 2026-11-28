//! Owning regression for the ACTUAL `canvas_open` argument parser (`open_args::parse_open`, called by `native::open`
//! before locate, authorization or creation). No AppHandle, no fake effect.
//!
//! Scenarios: unknown nested `create` keys; present wrong-typed or null `worktree` versus the absent-key hello
//! default; blank and byte-length worktree bounds; blank and byte-length existing canvas identity; plus title,
//! outer exactly-one-key, explicit-worktree precedence, no-normalization and fixed-copy controls.
//! Rules (contracts 12.1): worktree is a string, nonblank after trim, <= 4096 UTF-8 bytes, unmodified; canvas id
//! nonblank, <= 512 bytes, unmodified; title nonempty (no trim), <= 256 bytes.
use serde_json::{json, Map, Value};

use super::{parse_open, OpenRequest};

const HELLO: &str = "/hello/worktree";

fn args(value: Value) -> Map<String, Value> {
    value.as_object().expect("object fixture").clone()
}
fn create(title: &str, worktree: &str) -> OpenRequest {
    OpenRequest::Create {
        title: title.to_owned(),
        worktree: Some(worktree.to_owned()),
        draft: false,
        import_motion: None,
    }
}
fn existing(canvas: &str) -> OpenRequest {
    OpenRequest::Existing {
        canvas: canvas.to_owned(),
    }
}
fn refused(value: Value, hello: Option<&str>) -> String {
    let error = parse_open(&args(value), hello).expect_err("must be refused before any effect");
    assert_eq!(error.code, "invalid_arguments");
    format!("{error:?}")
}

// ---- validation scenarios ---------------------------------------------------------------------------------

#[test]
fn unknown_nested_create_keys_are_refused() {
    for extra in ["path", "slug", "Worktree", "TITLE", "run_id", "canvas", ""] {
        let mut inner = json!({"title": "T", "worktree": "/w"});
        inner[extra] = json!("not-echoed-value");
        assert!(!refused(json!({"create": inner}), Some(HELLO)).contains("not-echoed-value"));
    }
    refused(
        json!({"create": {"title": "T", "extra": {"nested": 1}}}),
        Some(HELLO),
    );
    refused(json!({"create": {"title": "T", "extra": 1}}), None);
}

#[test]
fn invalid_present_worktree_is_refused_and_never_falls_back_to_the_hello_workspace() {
    for bad in [
        json!(5),
        json!(true),
        json!(null),
        json!(["/x"]),
        json!({"path": "/x"}),
        json!(1.5),
    ] {
        let value = json!({"create": {"title": "T", "worktree": bad}});
        refused(value.clone(), Some(HELLO));
        refused(value, None);
    }
}

#[test]
fn worktree_blank_and_byte_bounds_follow_the_daemon_rule() {
    assert_eq!(
        parse_open(
            &args(json!({"create": {"title": "T", "worktree": "a".repeat(4096)}})),
            None
        )
        .unwrap(),
        create("T", &"a".repeat(4096)),
        "exactly 4096 bytes is valid"
    );
    assert_eq!(
        parse_open(
            &args(json!({"create": {"title": "T", "worktree": "é".repeat(2048)}})),
            None
        )
        .unwrap(),
        create("T", &"é".repeat(2048)),
        "2048 two-byte characters is exactly 4096 bytes"
    );
    for bad in [
        "".to_owned(),
        "   ".to_owned(),
        "\t\n ".to_owned(),
        "a".repeat(4097),
        "é".repeat(2049),
    ] {
        refused(
            json!({"create": {"title": "T", "worktree": bad}}),
            Some(HELLO),
        );
    }
}

#[test]
fn existing_canvas_identity_is_nonblank_and_at_most_512_bytes() {
    for bad in [
        "".to_owned(),
        "   ".to_owned(),
        "\t\n".to_owned(),
        "a".repeat(513),
        "é".repeat(257),
    ] {
        refused(json!({"canvas": bad}), Some(HELLO));
    }
}

// ---- unchanged behavior -----------------------------------------------------------------------------------

#[test]
fn existing_canvas_boundary_values_are_accepted_unchanged() {
    assert_eq!(
        parse_open(&args(json!({"canvas": "a".repeat(512)})), None).unwrap(),
        existing(&"a".repeat(512))
    );
    assert_eq!(
        parse_open(&args(json!({"canvas": "é".repeat(256)})), None).unwrap(),
        existing(&"é".repeat(256))
    );
    assert_eq!(
        parse_open(&args(json!({"canvas": " cp_1 "})), None).unwrap(),
        existing(" cp_1 ")
    );
}

#[test]
fn valid_create_keeps_title_and_explicit_worktree() {
    let got = parse_open(
        &args(json!({"create": {"title": "Pricing", "worktree": "/repo/wt"}})),
        Some(HELLO),
    );
    assert_eq!(got.unwrap(), create("Pricing", "/repo/wt"));
}

#[test]
fn absent_worktree_defaults_to_the_hello_workspace_and_stays_unset_without_one() {
    assert_eq!(
        parse_open(&args(json!({"create": {"title": "T"}})), Some(HELLO)).unwrap(),
        create("T", HELLO)
    );
    // A personal chat has no hello workspace: the daemon derives its folder from the principal.
    assert_eq!(
        parse_open(&args(json!({"create": {"title": "T"}})), None).unwrap(),
        OpenRequest::Create {
            title: "T".to_owned(),
            worktree: None,
            draft: false,
            import_motion: None,
        }
    );
}

#[test]
fn explicit_worktree_wins_over_the_hello_workspace() {
    let got = parse_open(
        &args(json!({"create": {"title": "T", "worktree": "/explicit"}})),
        Some(HELLO),
    );
    assert_eq!(got.unwrap(), create("T", "/explicit"));
}

#[test]
fn a_nonblank_worktree_is_passed_through_unnormalized() {
    let got = parse_open(
        &args(json!({"create": {"title": "T", "worktree": " /w "}})),
        Some(HELLO),
    );
    assert_eq!(got.unwrap(), create("T", " /w "));
}

#[test]
fn title_must_be_a_nonempty_string_of_at_most_256_bytes() {
    assert_eq!(
        parse_open(
            &args(json!({"create": {"title": "t".repeat(256)}})),
            Some(HELLO)
        )
        .unwrap(),
        create(&"t".repeat(256), HELLO)
    );
    assert_eq!(
        parse_open(
            &args(json!({"create": {"title": "é".repeat(128)}})),
            Some(HELLO)
        )
        .unwrap(),
        create(&"é".repeat(128), HELLO)
    );
    for bad in [
        json!(""),
        json!("t".repeat(257)),
        json!("é".repeat(129)),
        json!(5),
        json!(null),
        json!(["T"]),
    ] {
        refused(json!({"create": {"title": bad}}), Some(HELLO));
    }
    refused(json!({"create": {}}), Some(HELLO));
    refused(json!({"create": {"worktree": "/w"}}), Some(HELLO));
}

#[test]
fn the_exactly_one_key_outer_shape_is_unchanged() {
    assert_eq!(
        parse_open(&args(json!({"canvas": "cp_1"})), None).unwrap(),
        existing("cp_1")
    );
    refused(json!({}), Some(HELLO));
    refused(
        json!({"canvas": "cp_1", "create": {"title": "T"}}),
        Some(HELLO),
    );
    refused(json!({"canvas": "cp_1", "extra": 1}), Some(HELLO));
    refused(json!({"create": {"title": "T"}, "extra": 1}), Some(HELLO));
    refused(json!({"canvas": 5}), Some(HELLO));
    refused(json!({"create": "T"}), Some(HELLO));
    refused(json!({"create": [{"title": "T"}]}), Some(HELLO));
}

#[test]
fn refusals_use_fixed_copy_and_never_echo_the_supplied_values() {
    let secret = "/Users/secret/not-echoed";
    for value in [
        json!({"create": {"title": secret.repeat(20)}}),
        json!({"canvas": 5, "extra": secret}),
        json!({"create": secret}),
    ] {
        assert!(!refused(value, Some(HELLO)).contains("secret"));
    }
}

// ---- refusals name the field to fix (the real session sent `create:true` and `create:"<title>"`) ----------------

fn message(value: Value, hello: Option<&str>) -> String {
    parse_open(&args(value), hello)
        .expect_err("must be refused")
        .message
}

#[test]
fn a_create_that_is_not_an_object_points_at_create() {
    for bad in [json!(true), json!("Relay"), json!(null), json!(["Relay"])] {
        assert_eq!(
            message(json!({"create": bad}), Some(HELLO)),
            "The canvas_open arguments are not valid (field: create)."
        );
    }
}

#[test]
fn each_refusal_names_the_exact_field() {
    let cases = [
        (json!({}), "canvas"),
        (json!({"canvas": "a", "create": {"title": "T"}}), "create"),
        (json!({"canvas": ""}), "canvas"),
        (json!({"create": {"title": "T", "extra": 1}}), "create"),
        (json!({"create": {}}), "create.title"),
        (json!({"create": {"title": ""}}), "create.title"),
        (
            json!({"create": {"title": "T", "worktree": 5}}),
            "create.worktree",
        ),
    ];
    for (value, field) in cases {
        assert_eq!(
            message(value.clone(), Some(HELLO)),
            format!("The canvas_open arguments are not valid (field: {field})."),
            "{value}"
        );
    }
}
