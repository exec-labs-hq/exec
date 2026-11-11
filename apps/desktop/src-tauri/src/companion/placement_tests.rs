use super::*;

const MAIN: Area = (0, 90, 1512, 859);
const RIGHT: Area = (1512, -98, 1920, 1080);
const SIZE: (i32, i32) = (340, 64);

#[test]
fn first_time_it_sits_bottom_center_above_the_dock() {
    assert_eq!(place(None, SIZE, &[MAIN], MAIN), (586, 90 + 859 - 64 - 48));
}

#[test]
fn a_position_the_person_chose_is_kept() {
    assert_eq!(place(Some((300, 400)), SIZE, &[MAIN], MAIN), (300, 400));
}

#[test]
fn a_negative_origin_screen_counts_as_a_screen() {
    let at = (2000, -50);
    assert_eq!(place(Some(at), SIZE, &[MAIN, RIGHT], MAIN), at);
}

#[test]
fn a_position_on_an_unplugged_display_falls_back_instead_of_being_lost() {
    let at = (2000, -50);
    assert_eq!(
        place(Some(at), SIZE, &[MAIN], MAIN),
        (586, 90 + 859 - 64 - 48)
    );
}

#[test]
fn a_tiny_screen_never_pushes_the_pill_above_it() {
    let small: Area = (0, 0, 800, 100);
    assert_eq!(place(None, SIZE, &[small], small).1, 0);
}

#[test]
fn screens_of_different_density_end_up_in_one_space() {
    // The main screen is 2x and reports pixels; the screen beside it is 1x. Used together as raw
    // pixels, a spot on the 1x screen lands in the wrong place on the 2x one.
    let main = logical_area((0, 180), (3024, 1718), 2.0);
    let beside = logical_area((1512, -98), (1920, 1080), 1.0);
    assert_eq!(main, (0, 90, 1512, 859));
    assert_eq!(beside, RIGHT);
}

#[test]
fn the_menu_opens_above_when_the_screen_has_room() {
    let pill = (586, 90 + 859 - 64 - 48);
    assert_eq!(menu_side(pill, SIZE, 240, &[MAIN]), MenuSide::Above);
}

#[test]
fn the_menu_opens_below_when_the_pill_is_too_near_the_top() {
    assert_eq!(menu_side((300, 100), SIZE, 240, &[MAIN]), MenuSide::Below);
    assert_eq!(menu_side((300, 330), SIZE, 240, &[MAIN]), MenuSide::Above);
}

#[test]
fn room_is_measured_on_the_screen_the_pill_is_on() {
    let at = (2000, -50 + 100);
    assert_eq!(menu_side(at, SIZE, 240, &[MAIN, RIGHT]), MenuSide::Below);
    assert_eq!(
        menu_side((2000, 400), SIZE, 240, &[MAIN, RIGHT]),
        MenuSide::Above
    );
}

#[test]
fn a_pill_on_no_known_screen_gets_the_menu_below() {
    assert_eq!(menu_side((5000, 5000), SIZE, 240, &[MAIN]), MenuSide::Below);
}
