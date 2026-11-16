use super::*;

const MAIN: Area = (0, 90, 1512, 859);
const RIGHT: Area = (1512, -98, 1920, 1080);
const SIZE: (i32, i32) = (340, 64);

#[test]
fn compact_tab_clears_the_menu_bar_but_still_touches_the_other_display_edges() {
    assert_eq!(
        launcher_area((0, 0, 1512, 982), (80, 33, 1432, 881)),
        (0, 33, 1512, 949)
    );
    // A display above/left of the primary shares the same logical coordinate space.
    assert_eq!(
        launcher_area((-1920, -1080, 1920, 1080), (-1920, -1055, 1840, 1000)),
        (-1920, -1055, 1920, 1055)
    );
    assert_eq!(
        launcher_area((0, 0, 1512, 982), (0, 0, 1512, 914)),
        (0, 0, 1512, 982)
    );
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
    let pill = (586, 90 + 859 - 64);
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
