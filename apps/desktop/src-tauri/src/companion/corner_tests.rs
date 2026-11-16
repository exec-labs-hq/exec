use super::*;

#[test]
fn the_four_corners_touch_both_selected_edges() {
    let screen = (-1920, -200, 1920, 1080);
    let size = (32, 28);
    for (corner, origin) in [
        (Corner::TopLeft, (-1920, -200)),
        (Corner::TopRight, (-32, -200)),
        (Corner::BottomLeft, (-1920, 852)),
        (Corner::BottomRight, (-32, 852)),
    ] {
        assert_eq!(corner.at(size, screen), origin);
        assert_eq!(
            Corner::nearest((origin.0 + size.0 / 2, origin.1 + size.1 / 2), screen),
            corner
        );
    }
}

#[test]
fn the_nearest_corner_uses_the_screen_origin_and_chooses_bottom_right_on_a_tie() {
    let screen = (100, -100, 400, 200);
    assert_eq!(Corner::nearest((299, -1), screen), Corner::TopLeft);
    assert_eq!(Corner::nearest((300, -1), screen), Corner::TopRight);
    assert_eq!(Corner::nearest((299, 0), screen), Corner::BottomLeft);
    assert_eq!(Corner::nearest((300, 0), screen), Corner::BottomRight);
}

#[test]
fn oversized_controls_start_inside_the_available_area() {
    for corner in [
        Corner::TopLeft,
        Corner::TopRight,
        Corner::BottomLeft,
        Corner::BottomRight,
    ] {
        assert_eq!(corner.at((388, 64), (20, 30, 100, 40)), (20, 30));
    }
}

#[test]
fn native_corner_spelling_matches_the_renderer_contract() {
    for (corner, wire) in [
        (Corner::TopLeft, "top-left"),
        (Corner::TopRight, "top-right"),
        (Corner::BottomLeft, "bottom-left"),
        (Corner::BottomRight, "bottom-right"),
    ] {
        assert_eq!(serde_json::to_value(corner).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<Corner>(serde_json::json!(wire)).unwrap(),
            corner
        );
    }
}
