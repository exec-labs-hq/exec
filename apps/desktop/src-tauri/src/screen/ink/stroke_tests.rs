use super::*;

fn p(x: f64, y: f64) -> Point {
    Point { x, y }
}

fn drag(ink: &mut Ink, to: &[(f64, f64)]) {
    assert!(ink.begin(p(0.0, 0.0)));
    for (x, y) in to {
        ink.extend(p(*x, *y));
    }
}

#[test]
fn a_click_is_not_a_drawing() {
    let mut ink = Ink::default();
    assert!(ink.begin(p(10.0, 10.0)));
    assert_eq!(ink.end(), Ended::Dropped);
    assert!(ink.strokes().is_empty());
    assert!(!ink.has_drawing());
}

#[test]
fn a_tiny_wiggle_is_still_a_click() {
    let mut ink = Ink::default();
    drag(&mut ink, &[(3.0, 0.0), (3.0, 4.0), (0.0, 4.0)]);
    assert_eq!(ink.end(), Ended::Dropped);
}

#[test]
fn a_real_drag_is_kept() {
    let mut ink = Ink::default();
    drag(&mut ink, &[(20.0, 0.0), (40.0, 20.0)]);
    assert!(
        !ink.has_drawing(),
        "a drag in progress is not yet a drawing"
    );
    assert_eq!(ink.end(), Ended::Kept);
    assert!(ink.has_drawing());
    assert_eq!(ink.strokes().len(), 1);
}

#[test]
fn points_closer_than_a_step_are_skipped() {
    let mut ink = Ink::default();
    assert!(ink.begin(p(0.0, 0.0)));
    assert!(!ink.extend(p(0.5, 0.5)));
    assert!(ink.extend(p(5.0, 0.0)));
    assert_eq!(ink.strokes()[0].len(), 2);
}

#[test]
fn unusable_points_are_refused() {
    let mut ink = Ink::default();
    assert!(!ink.begin(p(f64::NAN, 0.0)));
    assert!(ink.begin(p(0.0, 0.0)));
    assert!(!ink.extend(p(f64::INFINITY, 0.0)));
    assert_eq!(ink.strokes()[0].len(), 1);
}

#[test]
fn lines_are_bounded() {
    let mut ink = Ink::default();
    for _ in 0..MAX_STROKES {
        drag(&mut ink, &[(30.0, 0.0)]);
        assert_eq!(ink.end(), Ended::Kept);
    }
    assert!(!ink.begin(p(0.0, 0.0)), "no more than MAX_STROKES lines");
    let mut ink = Ink::default();
    assert!(ink.begin(p(0.0, 0.0)));
    let mut x = 0.0;
    for _ in 0..MAX_POINTS + 10 {
        x += 2.0;
        ink.extend(p(x, 0.0));
    }
    assert_eq!(ink.strokes()[0].len(), MAX_POINTS);
}

#[test]
fn starting_a_line_finishes_the_one_in_progress() {
    let mut ink = Ink::default();
    drag(&mut ink, &[(30.0, 0.0)]);
    assert!(ink.begin(p(5.0, 5.0)));
    assert_eq!(ink.strokes().len(), 2);
    assert_eq!(ink.end(), Ended::Dropped);
    assert_eq!(ink.strokes().len(), 1);
}

#[test]
fn clear_forgets_everything() {
    let mut ink = Ink::default();
    drag(&mut ink, &[(30.0, 0.0)]);
    ink.end();
    ink.clear();
    assert!(ink.strokes().is_empty());
    assert_eq!(ink.end(), Ended::Nothing);
}
