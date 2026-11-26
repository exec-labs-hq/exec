use super::*;

#[test]
fn popout_labels_round_trip_to_their_tab() {
    let label = popout_window_label("canvas:3f2a-abc_1");
    assert_eq!(popout_tab_id(&label), Some("canvas:3f2a-abc_1"));
    assert!(is_studio_window(&label));
}

#[test]
fn only_console_and_popouts_are_studio_windows() {
    assert!(is_studio_window("console"));
    assert!(!is_studio_window("auth"));
    assert!(!is_studio_window("browser-popout-1"));
    assert_eq!(popout_tab_id("canvas-popout-"), None);
    assert_eq!(popout_tab_id("canvas-popout-a b"), None);
}

#[test]
fn any_label_targets_used_by_webview_listeners_reach_studio_windows() {
    assert!(is_studio_target(&EventTarget::AnyLabel {
        label: "console".into()
    }));
    assert!(is_studio_target(&EventTarget::AnyLabel {
        label: "canvas-popout-tab_1".into()
    }));
    assert!(!is_studio_target(&EventTarget::AnyLabel {
        label: "auth".into()
    }));
}

#[test]
fn popout_page_carries_the_payload_and_bounds_it() {
    let page = popout_page(r#"{"a":"b c"}"#).unwrap();
    assert!(page.starts_with("console.html?standalone_canvas="));
    assert!(!page.contains(' '));
    assert!(popout_page("").is_err());
    assert!(popout_page(&"x".repeat(MAX_PAYLOAD_BYTES + 1)).is_err());
}

#[test]
fn player_popout_payload_routes_to_standalone_player_and_validates_project_id() {
    let payload = r#"{"projectId":"cp_11111111-1111-1111-1111-111111111111","view":"player","title":"Preview"}"#;
    let page = popout_page(payload).unwrap();
    assert!(page.starts_with("console.html?standalone_player="));
    assert!(!page.contains(' '));
    let label = popout_window_label("player:cp_11111111-1111-1111-1111-111111111111");
    assert_eq!(
        popout_tab_id(&label),
        Some("player:cp_11111111-1111-1111-1111-111111111111")
    );
    assert!(is_studio_window(&label));
    assert!(popout_page(r#"{"projectId":"bad id","view":"player"}"#).is_err());
}

#[test]
fn tab_popout_payload_routes_to_standalone_tab() {
    let page = popout_page(r#"{"view":"tab","key":"tab-ab12","title":"notes.md"}"#).unwrap();
    assert!(page.starts_with("console.html?standalone_tab="));
    assert_eq!(
        window::tab_popout_title(r#"{"view":"tab","title":" notes.md "}"#).unwrap(),
        Some("notes.md".to_owned())
    );
    assert_eq!(
        window::tab_popout_title(r#"{"projectId":"p1"}"#).unwrap(),
        None
    );
}

#[test]
fn a_second_close_is_forced_only_after_the_first_went_unanswered() {
    let label = "canvas-popout-test_unresponsive";
    assert!(!unresponsive(label));
    note_request(label);
    assert!(!unresponsive(label));
    with_pending(|p| {
        p.insert(label.into(), Instant::now() - UNRESPONSIVE_AFTER);
    });
    assert!(unresponsive(label));
    forget_request(label);
    assert!(!unresponsive(label));
}
