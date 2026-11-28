use super::*;

fn facts(role: &str) -> Facts {
    Facts {
        role: Some(role.into()),
        ..Facts::default()
    }
}

#[test]
fn nothing_focused_is_absent() {
    assert_eq!(classify(None), Focus::Absent);
    assert_eq!(classify(Some(&Facts::default())), Focus::Absent);
}

#[test]
fn text_roles_are_editable() {
    for role in ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"] {
        assert_eq!(classify(Some(&facts(role))), Focus::Editable, "{role}");
    }
}

#[test]
fn a_password_field_is_secure_by_role_or_subrole() {
    assert_eq!(classify(Some(&facts("AXSecureTextField"))), Focus::Secure);
    let by_subrole = Facts {
        subrole: Some("AXSecureTextField".into()),
        ..facts("AXTextField")
    };
    assert_eq!(
        classify(Some(&by_subrole)),
        Focus::Secure,
        "a text field marked secure is still secure"
    );
}

#[test]
fn a_web_page_with_no_field_focused_is_not_editable() {
    assert_eq!(classify(Some(&facts("AXWebArea"))), Focus::NotEditable);
}

#[test]
fn buttons_labels_and_lists_are_not_editable() {
    for role in [
        "AXButton",
        "AXStaticText",
        "AXImage",
        "AXList",
        "AXTable",
        "AXLink",
        "AXCheckBox",
    ] {
        assert_eq!(classify(Some(&facts(role))), Focus::NotEditable, "{role}");
    }
}

#[test]
fn a_selectable_label_is_still_not_editable() {
    let label = Facts {
        has_selection: true,
        ..facts("AXStaticText")
    };
    assert_eq!(
        classify(Some(&label)),
        Focus::NotEditable,
        "a selection alone proves nothing for a known role"
    );
}

#[test]
fn a_container_is_unknown_until_it_says_it_edits() {
    assert_eq!(classify(Some(&facts("AXGroup"))), Focus::Unknown);
    let selectable = Facts {
        has_selection: true,
        ..facts("AXGroup")
    };
    assert_eq!(classify(Some(&selectable)), Focus::Editable);
    let settable = Facts {
        value_settable: true,
        ..facts("AXUnknown")
    };
    assert_eq!(classify(Some(&settable)), Focus::Editable);
}

#[test]
fn a_custom_role_with_a_settable_value_is_editable() {
    let custom = Facts {
        value_settable: true,
        ..facts("AXSomethingNew")
    };
    assert_eq!(classify(Some(&custom)), Focus::Editable);
}

#[test]
fn secure_input_blocks_even_a_known_editable_target() {
    assert!(!may_paste(Focus::Editable, true));
    assert!(may_paste(Focus::Editable, false));
}

#[test]
fn unknown_focus_fails_closed_even_without_secure_input() {
    assert!(!may_paste(Focus::Unknown, false));
    assert!(!may_paste(Focus::Unknown, true));
}

#[test]
fn nothing_is_pasted_into_a_secure_field_or_a_non_field() {
    for focus in [Focus::Secure, Focus::NotEditable, Focus::Absent] {
        assert!(!may_paste(focus, false), "{focus:?}");
        assert!(!may_paste(focus, true), "{focus:?}");
    }
}

#[test]
fn enabling_accessibility_sets_timeout_before_messaging_and_fails_closed() {
    use std::cell::Cell;
    let bounded = Cell::new(false);
    enable_bounded(
        || {
            bounded.set(true);
            true
        },
        || assert!(bounded.get()),
    );
    let sent = Cell::new(false);
    enable_bounded(|| false, || sent.set(true));
    assert!(!sent.get());
}
