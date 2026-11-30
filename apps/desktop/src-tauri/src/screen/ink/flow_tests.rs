use super::*;
use crate::screen::ink::machine::{Pen, Phase};
use crate::screen::ink::stroke::Point;
use crate::screen::ink::ScreenTool;

impl Controller {
    pub(crate) fn for_test() -> Arc<Self> {
        Arc::new(Self {
            app: None,
            machine: Mutex::new(Machine::default()),
            target: Mutex::new(None),
            overlay_window: AtomicU32::new(0),
            release: ReleaseHold::default(),
            drawing: Mutex::default(),
            started: Instant::now(),
        })
    }

    pub(crate) fn phase(&self) -> Phase {
        lock(&self.machine).phase()
    }
}
fn sample_drawing(path: &str) -> Drawing {
    Drawing {
        path: path.into(),
        app: "Cursor".into(),
        window: "main.rs".into(),
        display: "display 1 of 1".into(),
        tool: Some(ScreenTool::Pencil),
    }
}

#[test]
fn cancel_clears_stored_drawing() {
    let controller = Controller::for_test();
    controller.set_drawing_for_epoch(0, Instant::now(), sample_drawing("/tmp/drawing-1.jpg"));
    controller.cancel();
    assert_eq!(controller.take_drawing(), None);
}

#[test]
fn stale_epoch_does_not_publish_drawing_after_new_press_or_cancel() {
    let controller = Controller::for_test();
    controller.dispatch(Event::KeyDown(ScreenTool::Pencil));
    controller.dispatch(Event::Timer(1));
    // Simulated capture started under epoch 1, then a new press begins before disk save finishes.
    let stale_epoch = 1;
    controller.pressed();
    controller.set_drawing_for_epoch(
        stale_epoch,
        Instant::now(),
        sample_drawing("/tmp/stale.jpg"),
    );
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
    assert!(controller.capture_target(0).is_none());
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
        let _ = m.handle(Event::KeyDown(ScreenTool::Pencil), 0);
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
        let _ = m.handle(Event::KeyDown(ScreenTool::Pencil), 400);
        let _ = m.handle(Event::Timer(3), 700);
        assert_eq!(m.phase(), Phase::Armed);
    }
    let stale_hidden = Cell::new(false);
    controller.finish_hide(|| stale_hidden.set(true));
    assert!(!stale_hidden.get());
}

#[test]
fn finishing_a_reply_retires_only_its_context_and_fences_a_late_save() {
    let controller = Controller::for_test();
    let cutoff = Instant::now();
    let older = cutoff - Duration::from_millis(1);
    controller.set_drawing_for_epoch(0, older, sample_drawing("/tmp/old.jpg"));
    controller.retire_replied_drawing(cutoff);
    controller.set_drawing_for_epoch(0, older, sample_drawing("/tmp/late.jpg"));
    assert_eq!(controller.take_drawing(), None);

    let newer = cutoff + Duration::from_millis(1);
    controller.set_drawing_for_epoch(0, newer, sample_drawing("/tmp/new.jpg"));
    controller.retire_replied_drawing(cutoff);
    assert_eq!(
        controller.take_drawing(),
        Some(sample_drawing("/tmp/new.jpg"))
    );
    assert_eq!(controller.take_drawing(), None);
}

#[test]
fn hands_free_screen_permission_denial_is_explicit_while_ptt_hold_stays_quiet() {
    use crate::voice_cues::{capture_cues, VoiceCue};

    assert_eq!(
        decide_show(false, false, true, false),
        ShowDecision::DeclineQuietly
    );
    assert_eq!(
        decide_show(true, true, true, false),
        ShowDecision::DeclineQuietly
    );
    assert_eq!(
        decide_show(true, false, false, false),
        ShowDecision::DeclinePttNoPermission
    );
    assert_eq!(
        decide_show(true, false, true, false),
        ShowDecision::DeclineHandsFreeNoPermission
    );
    assert_eq!(decide_show(true, false, true, true), ShowDecision::Show);

    let mut ptt_event = None;
    let ptt_cues = capture_cues(|| {
        ptt_event = overlay::on_show_declined(None, ShowDecision::DeclinePttNoPermission);
    });
    assert!(
        ptt_cues.is_empty(),
        "ordinary PTT hold without screen permission must play no error cue"
    );
    assert!(
        ptt_event.is_none(),
        "ordinary PTT hold without screen permission must emit no error toast"
    );

    let mut hf_event = None;
    let hf_cues = capture_cues(|| {
        hf_event = overlay::on_show_declined(None, ShowDecision::DeclineHandsFreeNoPermission);
    });
    assert_eq!(hf_cues, vec![VoiceCue::Error]);
    let event =
        hf_event.expect("hands-free hold without screen permission must surface actionable error");
    assert_eq!(event.kind, "screen_context_failed");
    assert_eq!(
        event.message,
        "Screen Recording access is not granted. Open Permissions to share your screen."
    );
    assert_eq!(event.fix_deeplink.as_deref(), Some("perms"));
    assert!(!event.transient);
}
