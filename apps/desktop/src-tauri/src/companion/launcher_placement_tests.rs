use super::*;

const SCREEN: Area = (0, 24, 1440, 876);
const SMALL: (i32, i32) = super::super::LAUNCHER;
const FULL: (i32, i32) = super::super::FULL;

#[test]
fn a_new_launcher_attaches_to_the_bottom_right_corner() {
    assert_eq!(
        fit(None, SMALL, &[SCREEN], SCREEN),
        (SCREEN.0 + SCREEN.2 - SMALL.0, SCREEN.1 + SCREEN.3 - SMALL.1)
    );
}

#[test]
fn an_old_middle_position_snaps_to_the_nearest_corner() {
    assert_eq!(resized((600, 400), SMALL, FULL, &[SCREEN], SCREEN), (0, 24));
}

#[test]
fn expanding_and_contracting_preserve_every_corner() {
    for corner in [
        Corner::TopLeft,
        Corner::TopRight,
        Corner::BottomLeft,
        Corner::BottomRight,
    ] {
        let small = corner.at(SMALL, SCREEN);
        let full = corner.at(FULL, SCREEN);
        assert_eq!(resized(small, SMALL, FULL, &[SCREEN], SCREEN), full);
        assert_eq!(resized(full, FULL, SMALL, &[SCREEN], SCREEN), small);
    }
}

#[test]
fn a_partially_off_screen_position_attaches_to_its_nearest_corner() {
    assert_eq!(fit(Some((-10, 10)), SMALL, &[SCREEN], SCREEN), (0, 24));
    assert_eq!(
        fit(Some((1410, 870)), SMALL, &[SCREEN], SCREEN),
        Corner::BottomRight.at(SMALL, SCREEN)
    );
}

#[test]
fn an_unplugged_monitor_falls_back_to_the_bottom_right_corner() {
    assert_eq!(
        fit(Some((2400, 300)), SMALL, &[SCREEN], SCREEN),
        Corner::BottomRight.at(SMALL, SCREEN)
    );
}

#[test]
fn a_secondary_monitor_can_have_negative_coordinates() {
    let left = (-1920, -200, 1920, 1080);
    assert_eq!(
        resized((-1910, -190), SMALL, FULL, &[left, SCREEN], SCREEN),
        (-1920, -200)
    );
    assert_eq!(
        fit(Some((-50, 830)), SMALL, &[left, SCREEN], SCREEN),
        Corner::BottomRight.at(SMALL, left)
    );
}

#[test]
fn the_center_selects_the_monitor_when_a_window_straddles_two_displays() {
    let left = (-1920, 0, 1920, 1080);
    assert_eq!(
        fit(Some((-10, 30)), FULL, &[left, SCREEN], SCREEN),
        Corner::TopLeft.at(FULL, SCREEN)
    );
}

#[test]
fn a_compact_corner_position_survives_the_old_center_normalization() {
    for corner in [
        Corner::TopLeft,
        Corner::TopRight,
        Corner::BottomLeft,
        Corner::BottomRight,
    ] {
        let at = corner.at(SMALL, SCREEN);
        let saved_full_origin = centered(at, SMALL, FULL);
        assert_eq!(
            resized(saved_full_origin, FULL, SMALL, &[SCREEN], SCREEN),
            at
        );
    }
}

#[test]
fn an_empty_monitor_list_and_a_tiny_fallback_still_return_a_corner() {
    let tiny = (-100, 20, 100, 40);
    assert_eq!(fit(None, FULL, &[], tiny), (-100, 20));
}
