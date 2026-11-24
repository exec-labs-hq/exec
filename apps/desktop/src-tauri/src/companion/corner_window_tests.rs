use super::*;

#[test]
fn a_pill_dragged_past_the_screen_edge_snaps_to_its_nearest_corner() {
    let screen = (-1920, 0, 1920, 1080);
    assert_eq!(
        choose_corner(Some((-2135, 10)), Some(Corner::BottomRight), screen, true),
        Corner::TopLeft
    );
    assert_eq!(
        choose_corner(Some((-170, -25)), Some(Corner::BottomLeft), screen, true),
        Corner::TopRight
    );
    assert_eq!(
        choose_corner(Some((-2135, 1060)), Some(Corner::TopRight), screen, true),
        Corner::BottomLeft
    );
    assert_eq!(
        choose_corner(Some((-170, 1060)), Some(Corner::TopLeft), screen, true),
        Corner::BottomRight
    );
}

#[test]
fn an_unplugged_monitor_places_on_the_fallback_display_without_overwriting_saved_coordinates() {
    let primary = DisplayArea {
        screen: (0, 0, 1512, 982),
        usable: (0, 0, 1512, 982),
    };
    let store = CompanionStore::default();
    store.remember_anchor((-2094, 9), Corner::TopLeft);

    let mut placed_at = None;
    let mut sync_moved_persisted = None;
    let corner = apply_with(&store, &[primary], Some(primary), LAUNCHER, false, |at| {
        placed_at = Some(at);
        let centered = launcher_placement::centered(at, LAUNCHER, ANCHOR_SIZE);
        sync_moved_persisted = Some(record_move(&store, centered, false));
        Ok(())
    })
    .unwrap();

    assert_eq!(corner, Corner::TopLeft);
    assert_eq!(placed_at, Some((0, 0)));
    assert_eq!(
        sync_moved_persisted,
        Some(false),
        "a synchronous Moved callback from programmatic placement must not trigger persistence"
    );
    let centered = launcher_placement::centered((0, 0), LAUNCHER, ANCHOR_SIZE);
    assert!(
        !record_move(&store, centered, false),
        "a queued Moved callback at the programmatic placement must also be ignored"
    );
    assert_eq!(store.position(), Some((-2094, 9)));
    assert_eq!(store.corner(), Some(Corner::TopLeft));
}

#[test]
fn reconnecting_an_external_monitor_restores_its_preserved_display_and_corner() {
    let primary = DisplayArea {
        screen: (0, 0, 1512, 982),
        usable: (0, 33, 1512, 949),
    };
    let external = DisplayArea {
        screen: (-1920, 0, 1920, 1080),
        usable: (-1920, 25, 1920, 1055),
    };
    let store = CompanionStore::default();
    store.remember_anchor((-2094, 9), Corner::TopLeft);

    let mut unplugged_at = None;
    apply_with(&store, &[primary], Some(primary), LAUNCHER, false, |at| {
        unplugged_at = Some(at);
        Ok(())
    })
    .unwrap();
    assert_eq!(unplugged_at, Some((0, 33)));
    assert_eq!(store.position(), Some((-2094, 9)));

    // Non-user OS relocation on unplug requests re-snap without overwriting saved coordinates.
    assert!(record_move(&store, (100, 100), false));
    assert_eq!(store.position(), Some((-2094, 9)));

    // Reconnecting the external display restores placement back onto that external display.
    let mut reconnected_at = None;
    apply_with(
        &store,
        &[primary, external],
        Some(primary),
        LAUNCHER,
        false,
        |at| {
            reconnected_at = Some(at);
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(reconnected_at, Some((-1920, 25)));
    assert_eq!(store.position(), Some((-2094, 9)));
}

#[test]
fn a_failed_native_placement_rolls_back_expected_origin_and_leaves_anchor_unchanged() {
    let primary = DisplayArea {
        screen: (0, 0, 1512, 982),
        usable: (0, 0, 1512, 982),
    };
    let store = CompanionStore::default();
    store.remember_anchor((100, 100), Corner::BottomRight);
    store.set_placed(Some((100, 100)));

    let err = apply_with(&store, &[primary], Some(primary), FULL, true, |_| {
        Err("window closed".into())
    });
    assert_eq!(err, Err("window closed".into()));
    assert_eq!(store.placed(), Some((100, 100)));
    assert_eq!(store.position(), Some((100, 100)));
    assert_eq!(store.corner(), Some(Corner::BottomRight));
}

#[test]
fn a_user_drag_on_the_fallback_display_commits_the_newly_chosen_display_and_corner() {
    let primary = DisplayArea {
        screen: (0, 0, 1512, 982),
        usable: (0, 0, 1512, 982),
    };
    let store = CompanionStore::default();
    store.remember_anchor((-2094, 9), Corner::TopLeft);

    assert!(record_move(&store, (1100, 900), true));
    let corner = apply_with(&store, &[primary], Some(primary), FULL, true, |_| Ok(())).unwrap();
    assert_eq!(corner, Corner::BottomRight);
    assert_eq!(
        store.position(),
        Some(launcher_placement::centered(
            Corner::BottomRight.at(FULL, primary.usable),
            FULL,
            ANCHOR_SIZE,
        ))
    );
    assert_eq!(store.corner(), Some(Corner::BottomRight));
}

#[test]
fn a_first_call_opens_the_card_in_the_bottom_right_of_the_work_area() {
    let display = DisplayArea {
        screen: (0, 0, 1512, 982),
        usable: (0, 33, 1512, 899),
    };
    let store = CompanionStore::default();
    let corner = apply_with(&store, &[display], Some(display), FULL, false, |at| {
        assert_eq!(FULL, (226, 120));
        assert_eq!(at, (1286, 812));
        Ok(())
    })
    .unwrap();
    assert_eq!(corner, Corner::BottomRight);
}
