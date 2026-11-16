use super::*;

#[test]
fn a_drag_has_an_explicit_native_begin_and_end() {
    let progress = DragProgress::default();
    assert_eq!(
        progress.snapshot(),
        DragFeedback {
            revision: 0,
            dragging: false
        }
    );
    let begun = progress.begin();
    assert!(begun.dragging);
    assert_eq!(progress.snapshot(), begun);
    let ended = progress.finish(begun.revision).unwrap();
    assert!(!ended.dragging);
    assert!(ended.revision > begun.revision);
    assert_eq!(progress.snapshot(), ended);
}

#[test]
fn an_older_drag_cannot_clear_the_highlight_of_a_newer_drag() {
    let progress = DragProgress::default();
    let first = progress.begin();
    let second = progress.begin();
    assert!(second.revision > first.revision);
    assert_eq!(progress.finish(first.revision), None);
    assert_eq!(progress.snapshot(), second);
    assert!(progress.finish(second.revision).is_some());
}

#[test]
fn duplicate_completions_do_not_advance_or_resurrect_feedback() {
    let progress = DragProgress::default();
    assert_eq!(progress.finish(0), None);
    let begun = progress.begin();
    let ended = progress.finish(begun.revision).unwrap();
    assert_eq!(progress.finish(begun.revision), None);
    assert_eq!(progress.finish(ended.revision), None);
    assert_eq!(progress.snapshot(), ended);
}

#[test]
fn the_native_feedback_matches_the_renderer_wire_shape() {
    assert_eq!(
        serde_json::to_value(feedback(3)).unwrap(),
        serde_json::json!({ "revision": 3, "dragging": true })
    );
}
