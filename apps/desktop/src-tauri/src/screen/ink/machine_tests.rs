use super::*;

const A: Point = Point { x: 0.0, y: 0.0 };
const B: Point = Point { x: 40.0, y: 0.0 };

fn timer(effects: &[Effect]) -> Option<(u64, u64)> {
    effects.iter().find_map(|e| match e {
        Effect::Timer { id, after_ms } => Some((*id, *after_ms)),
        _ => None,
    })
}

fn capture_epoch(effects: &[Effect]) -> Option<u64> {
    effects.iter().find_map(|e| match e {
        Effect::Capture { epoch, .. } => Some(*epoch),
        _ => None,
    })
}

fn armed() -> Machine {
    let mut m = Machine::default();
    let hold = timer(&m.handle(Event::KeyDown(ScreenTool::Pencil), 0)).unwrap();
    assert_eq!(hold.1, HOLD_MS);
    assert!(m
        .handle(Event::Timer(hold.0), HOLD_MS)
        .contains(&Effect::Show));
    m
}

/// Draw one line, returning the settle timer that is now running.
fn draw(m: &mut Machine, now: u64) -> (u64, u64) {
    m.handle(Event::Pen(Pen::Down(A)), now);
    m.handle(Event::Pen(Pen::Move(B)), now);
    timer(&m.handle(Event::Pen(Pen::Up), now)).expect("settle timer")
}

#[test]
fn a_quick_tap_never_shows_the_layer() {
    let mut m = Machine::default();
    let hold = timer(&m.handle(Event::KeyDown(ScreenTool::Pencil), 0)).unwrap();
    let up = m.handle(Event::KeyUp, 100);
    assert_eq!(up, vec![Effect::Release]);
    assert!(
        m.handle(Event::Timer(hold.0), HOLD_MS).is_empty(),
        "the old timer is stale"
    );
    assert_eq!(m.phase(), Phase::Idle);
}

#[test]
fn holding_the_key_shows_the_layer_and_releasing_hides_it() {
    let mut m = armed();
    assert_eq!(m.phase(), Phase::Armed);
    assert_eq!(
        m.handle(Event::KeyUp, 900),
        vec![Effect::Hide, Effect::Release]
    );
}

#[test]
fn with_no_drawing_nothing_is_captured() {
    let mut m = armed();
    m.handle(Event::Pen(Pen::Down(A)), 400);
    m.handle(Event::Pen(Pen::Up), 410); // a click
    assert_eq!(m.phase(), Phase::Armed);
    let up = m.handle(Event::KeyUp, 900);
    assert_eq!(capture_epoch(&up), None);
    assert!(up.contains(&Effect::Release));
}

#[test]
fn a_drawing_is_captured_after_the_settle_wait_and_the_ink_then_clears() {
    let mut m = armed();
    let settle = draw(&mut m, 500);
    assert_eq!(settle.1, SETTLE_MS);
    let fired = m.handle(Event::Timer(settle.0), 800);
    let epoch = capture_epoch(&fired).expect("capture");
    assert_eq!(m.phase(), Phase::Capturing);
    let done = m.handle(Event::CaptureDone(epoch), 1000);
    assert!(done.contains(&Effect::Repaint));
    assert!(m.strokes().is_empty());
    assert_eq!(
        m.phase(),
        Phase::Armed,
        "the key is still down, so drawing may go on"
    );
}

#[test]
fn a_second_drag_before_the_wait_ends_joins_the_first() {
    let mut m = armed();
    let first = draw(&mut m, 500);
    m.handle(Event::Pen(Pen::Down(A)), 600);
    assert!(
        m.handle(Event::Timer(first.0), 800).is_empty(),
        "the first timer was cancelled"
    );
    m.handle(Event::Pen(Pen::Move(B)), 650);
    let second = timer(&m.handle(Event::Pen(Pen::Up), 700)).unwrap();
    let fired = m.handle(Event::Timer(second.0), 1000);
    let Some(Effect::Capture { strokes, .. }) = fired
        .into_iter()
        .find(|e| matches!(e, Effect::Capture { .. }))
    else {
        panic!("no capture");
    };
    assert_eq!(strokes.len(), 2);
}

#[test]
fn releasing_the_key_with_a_drawing_captures_at_once_and_holds_the_release() {
    let mut m = armed();
    draw(&mut m, 500);
    let up = m.handle(Event::KeyUp, 600);
    let epoch = capture_epoch(&up).expect("captured at once");
    assert!(
        !up.contains(&Effect::Release),
        "the voice must not stop listening before the picture is sent"
    );
    let done = m.handle(Event::CaptureDone(epoch), 900);
    assert!(done.contains(&Effect::Release) && done.contains(&Effect::Hide));
    assert_eq!(m.phase(), Phase::Idle);
}

#[test]
fn releasing_while_a_picture_is_being_taken_waits_for_it() {
    let mut m = armed();
    let settle = draw(&mut m, 500);
    let epoch = capture_epoch(&m.handle(Event::Timer(settle.0), 800)).unwrap();
    let up = m.handle(Event::KeyUp, 850);
    assert!(up.is_empty());
    assert!(m
        .handle(Event::CaptureDone(epoch), 900)
        .contains(&Effect::Release));
}

#[test]
fn releasing_in_the_middle_of_a_drag_keeps_what_was_drawn() {
    let mut m = armed();
    m.handle(Event::Pen(Pen::Down(A)), 500);
    m.handle(Event::Pen(Pen::Move(B)), 520);
    assert!(capture_epoch(&m.handle(Event::KeyUp, 540)).is_some());
}

#[test]
fn pictures_are_spaced_so_the_service_keeps_each() {
    let mut m = armed();
    let first = draw(&mut m, 500);
    let epoch = capture_epoch(&m.handle(Event::Timer(first.0), 800)).unwrap();
    m.handle(Event::CaptureDone(epoch), 900);
    let second = draw(&mut m, 1_000);
    let early = m.handle(Event::Timer(second.0), 1_300);
    let (id, wait) = timer(&early).expect("must wait");
    assert_eq!(wait, 800 + MIN_CAPTURE_GAP_MS - 1_300);
    assert_eq!(
        capture_epoch(&m.handle(Event::Timer(id), 800 + MIN_CAPTURE_GAP_MS)),
        Some(epoch + 1)
    );
}

#[test]
fn cancel_drops_everything_and_a_late_picture_is_stale() {
    let mut m = armed();
    let settle = draw(&mut m, 500);
    let epoch = capture_epoch(&m.handle(Event::Timer(settle.0), 800)).unwrap();
    let cancelled = m.handle(Event::Cancel, 850);
    assert!(cancelled.contains(&Effect::Hide) && cancelled.contains(&Effect::Release));
    assert!(!m.is_current(epoch));
    assert!(m.handle(Event::CaptureDone(epoch), 900).is_empty());
    assert_eq!(m.phase(), Phase::Idle);
}

#[test]
fn a_declined_layer_leaves_the_voice_key_alone() {
    let mut m = Machine::default();
    let hold = timer(&m.handle(Event::KeyDown(ScreenTool::Pencil), 0)).unwrap();
    m.handle(Event::Declined, 10);
    assert!(m.handle(Event::Timer(hold.0), HOLD_MS).is_empty());
    assert_eq!(m.handle(Event::KeyUp, 500), vec![Effect::Release]);
}

#[test]
fn the_watchdog_frees_a_layer_whose_key_release_never_came() {
    let mut m = Machine::default();
    let hold = timer(&m.handle(Event::KeyDown(ScreenTool::Pencil), 0)).unwrap();
    let shown = m.handle(Event::Timer(hold.0), HOLD_MS);
    let Some(Effect::Watchdog { id, .. }) = shown
        .into_iter()
        .find(|e| matches!(e, Effect::Watchdog { .. }))
    else {
        panic!("no watchdog");
    };
    assert!(m
        .handle(Event::Watchdog(id), WATCHDOG_MS)
        .contains(&Effect::Hide));
    assert_eq!(m.phase(), Phase::Idle);
}

#[test]
fn a_new_press_while_a_picture_is_in_flight_does_not_inherit_the_old_release() {
    let mut m = armed();
    let settle = draw(&mut m, 500);
    let epoch = capture_epoch(&m.handle(Event::Timer(settle.0), 800)).unwrap();
    m.handle(Event::KeyUp, 850);
    m.handle(Event::KeyDown(ScreenTool::Pencil), 870);
    let done = m.handle(Event::CaptureDone(epoch), 900);
    assert!(!done.contains(&Effect::Release));
    assert_eq!(m.phase(), Phase::Armed);
}

#[test]
fn declined_after_show_disarms_the_layer_and_captures_nothing() {
    let mut m = Machine::default();
    let hold = timer(&m.handle(Event::KeyDown(ScreenTool::Pencil), 0)).unwrap();
    let shown = m.handle(Event::Timer(hold.0), HOLD_MS);
    assert!(shown.contains(&Effect::Show));
    let Some(Effect::Watchdog { id: wd, .. }) = shown
        .into_iter()
        .find(|e| matches!(e, Effect::Watchdog { .. }))
    else {
        panic!("no watchdog");
    };
    m.handle(Event::Declined, HOLD_MS);
    assert_eq!(m.phase(), Phase::Idle);
    m.handle(Event::Pen(Pen::Down(A)), HOLD_MS + 10);
    m.handle(Event::Pen(Pen::Move(B)), HOLD_MS + 20);
    m.handle(Event::Pen(Pen::Up), HOLD_MS + 30);
    let up = m.handle(Event::KeyUp, 500);
    assert_eq!(up, vec![Effect::Release]);
    assert!(m.handle(Event::Watchdog(wd), WATCHDOG_MS).is_empty());
}

#[test]
fn a_new_press_invalidates_an_in_flight_capture_epoch() {
    let mut m = armed();
    let settle = draw(&mut m, 500);
    let epoch = capture_epoch(&m.handle(Event::Timer(settle.0), 800)).unwrap();
    assert!(m.is_current(epoch));
    m.handle(Event::KeyUp, 850);
    m.handle(Event::KeyDown(ScreenTool::Pencil), 870);
    assert!(!m.is_current(epoch));
}

#[test]
fn releasing_the_key_respects_min_capture_gap_and_holds_release_until_done() {
    let mut m = armed();
    let first = draw(&mut m, 300);
    let epoch1 = capture_epoch(&m.handle(Event::Timer(first.0), 600)).unwrap();
    m.handle(Event::CaptureDone(epoch1), 700);

    draw(&mut m, 900);
    let up = m.handle(Event::KeyUp, 1_100);
    assert_eq!(capture_epoch(&up), None);
    assert!(!up.contains(&Effect::Release));
    assert_eq!(m.phase(), Phase::Settling);
    let (gap_id, wait) = timer(&up).expect("gap timer");
    assert_eq!(wait, 700);

    let second = m.handle(Event::Timer(gap_id), 1_800);
    let epoch2 = capture_epoch(&second).expect("second capture at t = 1800");
    assert!(!second.contains(&Effect::Release));

    let done = m.handle(Event::CaptureDone(epoch2), 1_900);
    assert!(done.contains(&Effect::Release) && done.contains(&Effect::Hide));
    assert_eq!(m.phase(), Phase::Idle);
}

#[test]
fn cancel_or_new_press_during_release_gap_wait_aborts_pending_capture() {
    let mut m = armed();
    let first = draw(&mut m, 300);
    let epoch1 = capture_epoch(&m.handle(Event::Timer(first.0), 600)).unwrap();
    m.handle(Event::CaptureDone(epoch1), 700);
    draw(&mut m, 900);
    let (gap_id, _) = timer(&m.handle(Event::KeyUp, 1_100)).expect("gap timer");
    let cancelled = m.handle(Event::Cancel, 1_200);
    assert!(cancelled.contains(&Effect::Release) && cancelled.contains(&Effect::Hide));
    assert!(m.handle(Event::Timer(gap_id), 1_800).is_empty());

    let mut m2 = armed();
    let first2 = draw(&mut m2, 300);
    let ep1 = capture_epoch(&m2.handle(Event::Timer(first2.0), 600)).unwrap();
    m2.handle(Event::CaptureDone(ep1), 700);
    draw(&mut m2, 900);
    let (gap_id2, _) = timer(&m2.handle(Event::KeyUp, 1_100)).expect("gap timer");
    m2.handle(Event::KeyDown(ScreenTool::Pencil), 1_200);
    assert!(
        m2.handle(Event::Timer(gap_id2), 1_800).is_empty(),
        "old press gap timer must not capture old strokes into the new press"
    );
}
