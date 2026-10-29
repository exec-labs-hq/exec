use super::message::*;
use super::types::{OrchestrationAccess, SwarmIsolation};

/// Every variant must round trip through its text and agree with serde, or a
/// stored row could not be read back or a JSON field would spell it differently.
macro_rules! assert_round_trips {
    ($($enum:ident),+ $(,)?) => {$(
        for variant in $enum::ALL {
            assert_eq!($enum::parse(variant.as_str()), Some(*variant));
            assert_eq!(
                serde_json::to_value(variant).unwrap(),
                serde_json::Value::String(variant.as_str().to_owned())
            );
        }
        assert_eq!($enum::parse("sibling"), None);
        assert_eq!($enum::parse(""), None);
        assert_eq!($enum::parse("Shared"), None, "case matters");
    )+};
}

#[test]
fn every_wire_enum_round_trips_and_refuses_unknown_text() {
    assert_round_trips!(
        SenderKind,
        Relation,
        MessageKind,
        Authority,
        Outcome,
        SystemEvent,
        ResultSource,
        Resolution,
        SwarmIsolation,
        OrchestrationAccess,
    );
}

#[test]
fn a_relation_can_never_be_a_sibling() {
    let texts: Vec<_> = Relation::ALL
        .iter()
        .map(|relation| relation.as_str())
        .collect();
    assert_eq!(texts, ["parent", "child", "user", "system"]);
}

#[test]
fn the_inbox_classes_match_the_reserved_control_capacity() {
    use InboxClass::*;
    let classes: Vec<_> = MessageKind::ALL
        .iter()
        .map(|kind| (kind.as_str(), kind.inbox_class()))
        .collect();
    assert_eq!(
        classes,
        [
            ("status", Soft),
            ("question", Control),
            ("answer", Control),
            ("hint", Soft),
            ("directive", Control),
            ("result", Exempt),
        ]
    );
    for kind in MessageKind::ALL {
        assert_eq!(
            kind.is_pinned_while_unread(),
            kind.inbox_class() != Soft,
            "{kind:?}"
        );
    }
}
