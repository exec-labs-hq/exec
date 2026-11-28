use super::*;

fn showing(overlay: &Overlay, docked: bool) {
    *overlay.view.lock().unwrap() = View {
        pill: Some(Name::Listening),
    };
    overlay.docked.store(docked, Ordering::Release);
}

#[test]
fn a_take_shows_in_the_corner_tab_or_the_sidebar_never_both() {
    let overlay = Overlay::default();
    showing(&overlay, false);
    assert_eq!(overlay.current().pill, Some(Name::Listening));
    assert_eq!(overlay.current_for_console().pill, None);

    showing(&overlay, true);
    assert_eq!(overlay.current().pill, None);
    assert_eq!(overlay.current_for_console().pill, Some(Name::Listening));
}
