use super::*;
use crate::screen::ink::machine::{Pen, Phase};
use crate::screen::ink::stroke::Point;

fn sample_drawing(path: &str) -> Drawing {
    Drawing {
        path: path.into(),
        app: "Cursor".into(),
        window: "main.rs".into(),
        display: "display 1 of 1".into(),
    }
}

#[test]
fn cancel_clears_stored_drawing() {
    let controller = Controller::for_test();
    controller.set_drawing(Some(sample_drawing("/tmp/drawing-1.jpg")));
    controller.cancel();
    assert_eq!(controller.take_drawing(), None);
}

#[test]
fn stale_epoch_does_not_publish_drawing_after_new_press_or_cancel() {
    let controller = Controller::for_test();
    controller.dispatch(Event::KeyDown);
    controller.dispatch(Event::Timer(1));
    // Simulated capture started under epoch 1, then a new press begins before disk save finishes.
    let stale_epoch = 1;
    controller.pressed();
    controller.dispatch(Event::KeyDown);
    controller.set_drawing_for_epoch(stale_epoch, sample_drawing("/tmp/stale.jpg"));
    assert_eq!(controller.take_drawing(), None);
}

#[test]
fn poisoned_mutexes_do_not_panic_when_pen_events_arrive() {
    let controller = Controller::for_test();
    let poisoned = controller.clone();
    let _ = std::thread::spawn(move || {
        let _m = poisoned.machine.lock().unwrap();
        let _t = poisoned.target.lock().unwrap();
        let _c = poisoned.drawing.lock().unwrap();
        panic!("poison controller mutexes");
    })
    .join();

    controller.dispatch(Event::Pen(Pen::Down(Point { x: 1.0, y: 2.0 })));
    controller.dispatch(Event::Pen(Pen::Move(Point { x: 25.0, y: 2.0 })));
    controller.dispatch(Event::Pen(Pen::Up));
    assert!(controller.target().is_none());
    assert_eq!(controller.take_drawing(), None);
    assert_eq!(controller.phase(), Phase::Idle);
}

#[test]
fn deferred_main_thread_show_after_key_up_does_not_strand_overlay() {
    use std::cell::Cell;

    let controller = Controller::for_test();
    // Machine reaches Armed on background timer, queuing finish_show for the main thread,
    // then KeyUp arrives and transitions Machine back to Idle before finish_show runs.
    {
        let mut m = lock(&controller.machine);
        let _ = m.handle(Event::KeyDown, 0);
        let _ = m.handle(Event::Timer(1), 300);
        assert_eq!(m.phase(), Phase::Armed);
    }
    controller.released(Box::new(|| {}));
    assert_eq!(controller.phase(), Phase::Idle);

    let shown = Cell::new(false);
    let hidden = Cell::new(false);
    controller.finish_show(
        || {
            shown.set(true);
            77
        },
        || hidden.set(true),
    );
    assert!(
        !shown.get(),
        "stale Show queued before KeyUp must not show panel"
    );
    assert!(hidden.get());
    assert_eq!(controller.overlay_window(), 0);

    // Conversely, a stale Hide running after a newer press has already Armed must not hide it.
    {
        let mut m = lock(&controller.machine);
        let _ = m.handle(Event::KeyDown, 400);
        let _ = m.handle(Event::Timer(3), 700);
        assert_eq!(m.phase(), Phase::Armed);
    }
    let stale_hidden = Cell::new(false);
    controller.finish_hide(|| stale_hidden.set(true));
    assert!(!stale_hidden.get());
}
