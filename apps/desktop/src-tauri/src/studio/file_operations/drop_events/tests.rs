use super::*;
use crate::studio::file_operations::drop_registry::DropRegistry;

#[test]
fn only_bounded_absolute_native_metadata_is_admitted() {
    let paths = vec![PathBuf::from("/tmp/native-image.png")];
    assert!(valid_metadata(&paths, 24.0, 48.0));
    for (paths, x, y) in [
        (Vec::new(), 0.0, 0.0),
        (vec![PathBuf::from("relative.png")], 0.0, 0.0),
        (
            vec![PathBuf::from(format!("/{}", "x".repeat(MAX_PATH_BYTES)))],
            0.0,
            0.0,
        ),
        (
            vec![PathBuf::from("/tmp/file"); MAX_IMPORT_FILES + 1],
            0.0,
            0.0,
        ),
        (paths.clone(), f64::NAN, 0.0),
        (paths, f64::INFINITY, 0.0),
    ] {
        assert!(!valid_metadata(&paths, x, y));
    }
}

#[test]
fn physical_positions_convert_once_to_css_window_pixels() {
    assert_eq!(css_coordinates((120.0, 240.0), 2.0), Some((60.0, 120.0)));
    assert_eq!(css_coordinates((-20.0, 10.0), 1.25), Some((-16.0, 8.0)));
    for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(css_coordinates((120.0, 240.0), scale), None);
    }
    assert_eq!(css_coordinates((f64::MAX, 1.0), f64::MIN_POSITIVE), None);
}

#[test]
fn drag_state_and_monotonic_throttle_are_isolated_per_studio_window() {
    let registry = DropRegistry::default();
    let t0 = Instant::now();

    assert!(registry.drag_enter("console", true, t0));
    assert!(registry.drag_enter("studio-popout-1", true, t0));

    // Leaving the popout window must not cancel an active drag over the main console window.
    registry.drag_leave("studio-popout-1");
    assert!(!registry.drag_over("studio-popout-1", t0 + DRAG_THROTTLE, DRAG_THROTTLE));

    // Console window throttles within 32ms and emits again once 32ms elapses.
    assert!(!registry.drag_over("console", t0 + Duration::from_millis(10), DRAG_THROTTLE));
    assert!(registry.drag_over("console", t0 + DRAG_THROTTLE, DRAG_THROTTLE));

    //Invalid metadata on re-enter clears active state for that window only.
    assert!(!registry.drag_enter("console", false, t0 + Duration::from_millis(80)));
    assert!(!registry.drag_over("console", t0 + Duration::from_millis(120), DRAG_THROTTLE));
}
