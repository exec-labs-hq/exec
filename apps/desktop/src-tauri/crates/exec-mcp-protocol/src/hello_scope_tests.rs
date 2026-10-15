use super::HelloFrame;
use serde_json::json;

#[test]
fn debug_never_discloses_capabilities_but_serde_retains_the_wire_value() {
    const SECRET: &str = "synthetic_canvas_capability_0123456789";
    let frame: HelloFrame = serde_json::from_value(json!({
        "t": "hello", "v": 1, "token": SECRET,
    }))
    .unwrap();
    assert_eq!(serde_json::to_value(&frame).unwrap()["token"], SECRET);
    assert!(!format!("{frame:?}").contains(SECRET));

    #[derive(Debug)]
    struct Envelope {
        frame: HelloFrame,
    }
    let outer = Envelope { frame };
    assert_eq!(serde_json::to_value(&outer.frame).unwrap()["token"], SECRET);
    assert!(!format!("{outer:?}").contains(SECRET));
}

#[test]
fn debug_omits_potentially_sensitive_refusal_messages() {
    const SECRET: &str = "synthetic_canvas_capability_0123456789";
    let frame: HelloFrame = serde_json::from_value(json!({
        "t": "rejected", "code": "not_allowed", "message": SECRET,
    }))
    .unwrap();
    assert_eq!(serde_json::to_value(&frame).unwrap()["message"], SECRET);
    assert!(!format!("{frame:?}").contains(SECRET));
}

#[test]
fn ordinary_hello_and_welcome_omit_additive_restrictions() {
    for value in [json!({"t":"hello","v":1}), json!({"t":"welcome","v":1})] {
        let frame: HelloFrame = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(frame).unwrap(), value);
    }
}

#[test]
fn restrictions_are_preserved_in_the_wire() {
    for value in [
        json!({"t":"hello","v":1,"required_principal":"canvas"}),
        json!({"t":"welcome","v":1,"principal":"canvas"}),
    ] {
        let frame: HelloFrame = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(frame).unwrap(), value);
    }
}

#[test]
fn unknown_or_untyped_restrictions_are_invalid() {
    for invalid in [
        json!("conversation"),
        json!("local_user"),
        json!(true),
        json!(17),
        json!(null),
    ] {
        assert!(serde_json::from_value::<HelloFrame>(json!({
            "t":"hello","v":1,"required_principal":invalid,
        }))
        .is_err());
        assert!(serde_json::from_value::<HelloFrame>(json!({
            "t":"welcome","v":1,"principal":invalid,
        }))
        .is_err());
    }
}
