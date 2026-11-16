use super::*;
use crate::companion::corner::Corner;

unsafe extern "C" {
    fn exec_voice_drop_target_corner(x: f64, y: f64, width: f64, height: f64) -> i32;
}

#[test]
fn native_target_highlights_the_same_corner_as_the_final_rust_placement() {
    for (left, top, width, height) in [
        (0, 0, 1512, 982),
        (-1920, -1080, 1920, 1080),
        (1512, -98, 1919, 1079),
    ] {
        for x in [-1, 0, width / 2, width / 2 + 1, width - 1, width] {
            for y in [-1, 0, height / 2, height / 2 + 1, height - 1, height] {
                let expected = Corner::nearest((left + x, top + y), (left, top, width, height));
                // SAFETY: this exported function is pure arithmetic and touches no AppKit objects.
                let actual = unsafe {
                    exec_voice_drop_target_corner(
                        f64::from(x),
                        f64::from(y),
                        f64::from(width),
                        f64::from(height),
                    )
                };
                let corners = [
                    Corner::TopLeft,
                    Corner::TopRight,
                    Corner::BottomLeft,
                    Corner::BottomRight,
                ];
                assert_eq!(
                    corners[actual as usize], expected,
                    "{x},{y} on {width}x{height}"
                );
            }
        }
    }
}

#[test]
fn appkit_entry_points_refuse_work_off_the_main_thread() {
    assert!(objc2::MainThreadMarker::new().is_none());
    // SAFETY: both calls must return before touching AppKit when called from this test worker.
    unsafe {
        assert_eq!(
            exec_voice_drop_targets_show(std::ptr::null_mut(), 40.0, 36.0),
            -1
        );
        assert_eq!(exec_voice_drop_targets_hide(), -1);
    }
}
