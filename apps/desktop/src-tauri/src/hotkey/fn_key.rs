//! Listen-only modifier, Escape, and shortcut watcher.
//!
//! The callback only reads state and sends to a bounded queue: it never blocks, allocates,
//! takes a mutex, or lets a panic cross the FFI boundary. Worker threads own slow work.

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc::{sync_channel, SyncSender};
    use std::sync::Arc;
    use std::time::Duration;

    use core_foundation::base::TCFType;
    use core_foundation::mach_port::{CFMachPort, CFMachPortRef};
    use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop};
    use core_graphics::event::{
        CGEventField, CGEventMask, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement,
        EventField,
    };
    use core_graphics::sys::CGEventRef;

    use super::super::chord::{Gesture, HotkeyConfig};
    use super::super::tap_gate::{
        open_tap_once, reset_input_monitoring_gate, wait_until_input_monitoring_granted,
        TapOpenError,
    };
    use super::super::tap_state::{TapState, DROPPED_GESTURES, OTHER_INPUT_EVENTS};

    const RUNLOOP_SLICE: Duration = Duration::from_secs(1);
    const ESCAPE_KEYCODE: i64 = 53;
    const EVENT_KEY_DOWN: u32 = 10;
    const EVENT_FLAGS_CHANGED: u32 = 12;
    const EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
    const EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;
    static TAP_DISABLES: AtomicU64 = AtomicU64::new(0);
    const GESTURE_QUEUE_DEPTH: usize = 32;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventTapCreate(
            tap: CGEventTapLocation,
            place: CGEventTapPlacement,
            options: CGEventTapOptions,
            events_of_interest: CGEventMask,
            callback: TapCallback,
            user_info: *mut c_void,
        ) -> CFMachPortRef;
        fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
        fn CGEventGetIntegerValueField(event: CGEventRef, field: CGEventField) -> i64;
        fn CGEventGetFlags(event: CGEventRef) -> u64;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFMachPortInvalidate(port: CFMachPortRef);
    }

    type TapCallback = unsafe extern "C" fn(
        proxy: *const c_void,
        etype: u32,
        event: CGEventRef,
        user_info: *mut c_void,
    ) -> CGEventRef;

    /// # Safety
    /// Invoked by CoreGraphics with `user_info` pointing to a live `TapState`; `event` may be null.
    unsafe extern "C" fn tap_callback(
        _proxy: *const c_void,
        etype: u32,
        event: CGEventRef,
        user_info: *mut c_void,
    ) -> CGEventRef {
        if etype == EVENT_TAP_DISABLED_BY_TIMEOUT || etype == EVENT_TAP_DISABLED_BY_USER_INPUT {
            TAP_DISABLES.fetch_add(1, Ordering::Relaxed);
            return event;
        }
        if event.is_null() || user_info.is_null() {
            return event;
        }
        let state = &*(user_info as *const TapState);
        if OTHER_INPUT_EVENTS.contains(&etype) {
            state.other_input();
            return event;
        }
        let keycode = CGEventGetIntegerValueField(event, EventField::KEYBOARD_EVENT_KEYCODE);
        if etype == EVENT_KEY_DOWN {
            if keycode == ESCAPE_KEYCODE {
                state.emit(Gesture::Escape);
            } else {
                state.other_input();
            }
            return event;
        }
        if etype != EVENT_FLAGS_CHANGED {
            return event;
        }
        if let Ok(mut chord) = state.chord.try_borrow_mut() {
            if let Some(gesture) = chord.reconfigure(state.config.keys()) {
                state.emit(gesture);
            }
            if let Some(gesture) = chord.on_flags(keycode, CGEventGetFlags(event)) {
                state.emit(gesture);
            }
        }
        if let Ok(mut dictate) = state.dictate.try_borrow_mut() {
            if let Some(gesture) = dictate.reconfigure(state.config.dictate()) {
                state.emit(gesture);
            }
            if let Some(gesture) = dictate.on_flags(keycode, CGEventGetFlags(event)) {
                state.emit(gesture);
            }
        }
        event
    }

    pub fn spawn_fn_key_listener(
        config: Arc<HotkeyConfig>,
        on_ptt_down: impl Fn() + Send + 'static,
        on_ptt_up: impl Fn() + Send + 'static,
        on_hands_free_toggle: impl Fn() + Send + 'static,
        on_escape: impl Fn() + Send + 'static,
        on_dictate: impl Fn(Gesture) + Send + 'static,
    ) {
        let (tx, rx) = sync_channel::<Gesture>(GESTURE_QUEUE_DEPTH);
        let worker_config = config.clone();
        let worker = std::thread::Builder::new()
            .name("exec-voice-key-worker".into())
            .spawn(move || {
                while let Ok(gesture) = rx.recv() {
                    if !worker_config.admits(gesture) {
                        continue;
                    }
                    match gesture {
                        Gesture::PushToTalkDown => on_ptt_down(),
                        Gesture::PushToTalkUp => on_ptt_up(),
                        Gesture::HandsFreeToggle => on_hands_free_toggle(),
                        Gesture::Escape => on_escape(),
                        Gesture::DictateDown | Gesture::DictateUp | Gesture::DictateAbort => {
                            on_dictate(gesture)
                        }
                    }
                }
            });
        if let Err(error) = worker {
            tracing::warn!(target: "hotkey", kind = ?error.kind(), "voice-key worker not started; voice keys disabled");
            return;
        }
        let tap = std::thread::Builder::new()
            .name("exec-voice-key-tap".into())
            .spawn(move || run_tap(tx, config));
        if let Err(error) = tap {
            tracing::warn!(target: "hotkey", kind = ?error.kind(), "voice-key tap thread not started; voice keys disabled");
        }
    }

    fn create_listen_tap(event_mask: CGEventMask, user_info: *mut c_void) -> Option<CFMachPort> {
        // SAFETY: `tap_callback` matches CoreGraphics' signature and `user_info` stays live
        // until the returned `CFMachPort` is invalidated and dropped.
        let raw = unsafe {
            CGEventTapCreate(
                CGEventTapLocation::HID,
                CGEventTapPlacement::HeadInsertEventTap,
                CGEventTapOptions::ListenOnly,
                event_mask,
                tap_callback,
                user_info,
            )
        };
        (!raw.is_null()).then(|| unsafe { CFMachPort::wrap_under_create_rule(raw) })
    }

    fn invalidate_port(port: CFMachPort) {
        unsafe { CFMachPortInvalidate(port.as_concrete_TypeRef()) };
    }

    fn run_tap(gestures: SyncSender<Gesture>, config: Arc<HotkeyConfig>) {
        let event_mask: CGEventMask = OTHER_INPUT_EVENTS.iter().fold(
            (1 << EVENT_FLAGS_CHANGED) | (1 << EVENT_KEY_DOWN),
            |mask, event| mask | (1 << event),
        );
        let mut logged_waiting = false;
        let (source, mach_port, _state_guard, starting_keys) = loop {
            wait_until_input_monitoring_granted();
            let starting_keys = config.keys().label();
            let state = TapState::new(gestures.clone(), config.clone());
            match open_tap_once(
                state,
                |ptr| create_listen_tap(event_mask, ptr),
                invalidate_port,
                |p| p.create_runloop_source(0),
            ) {
                Ok((source, port, guard)) => break (source, port, guard, starting_keys),
                Err(TapOpenError::TapUnavailable) => {
                    reset_input_monitoring_gate();
                    if !logged_waiting {
                        logged_waiting = true;
                        tracing::info!(target: "hotkey", "voice-key tap not yet active; waiting for Input Monitoring readiness");
                    }
                }
                Err(TapOpenError::RunloopSourceFailed) => {
                    tracing::warn!(target: "hotkey", "voice-key runloop source failed; voice keys disabled");
                    return;
                }
            }
        };
        drop(gestures);
        drop(config);
        let runloop = CFRunLoop::get_current();
        unsafe {
            runloop.add_source(&source, kCFRunLoopDefaultMode);
            CGEventTapEnable(mach_port.as_concrete_TypeRef(), true);
        }
        tracing::info!(target: "hotkey", keys = starting_keys, "voice keys active");
        let (mut reported_disables, mut reported_drops) = (0_u64, 0_u64);
        loop {
            unsafe {
                CGEventTapEnable(mach_port.as_concrete_TypeRef(), true);
                CFRunLoop::run_in_mode(kCFRunLoopDefaultMode, RUNLOOP_SLICE, false);
            }
            let disables = TAP_DISABLES.load(Ordering::Relaxed);
            if disables != reported_disables {
                tracing::warn!(target: "hotkey", count = disables - reported_disables, "voice-key tap was disabled by macOS; re-enabled");
                reported_disables = disables;
            }
            let drops = DROPPED_GESTURES.load(Ordering::Relaxed);
            if drops != reported_drops {
                tracing::warn!(target: "hotkey", count = drops - reported_drops, "dropped voice gestures; worker is not keeping up");
                reported_drops = drops;
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::super::super::chord::TalkKeys;
        use std::sync::{atomic::AtomicUsize, mpsc::TryRecvError, Mutex};

        include!("fn_key_tests.rs");

        struct DropProbe<'a>(&'a AtomicUsize, &'a Mutex<Vec<&'static str>>);
        impl Drop for DropProbe<'_> {
            fn drop(&mut self) {
                self.0.fetch_add(1, Ordering::SeqCst);
                self.1.lock().unwrap().push("drop_state");
            }
        }

        #[test]
        fn tap_state_drops_once_on_null_tap_and_after_port_invalidation_on_source_failure() {
            let (tx, rx) = sync_channel(4);
            let cfg = Arc::new(HotkeyConfig::new(TalkKeys::default()));
            let drops = AtomicUsize::new(0);
            let order = Mutex::new(Vec::new());

            let state = (
                TapState::new(tx.clone(), cfg.clone()),
                DropProbe(&drops, &order),
            );
            let res = open_tap_once::<_, (), ()>(state, |_| None, |_| {}, |_| Ok(()));
            assert!(matches!(res, Err(TapOpenError::TapUnavailable)));
            assert_eq!(drops.load(Ordering::SeqCst), 1);
            assert_eq!(Arc::strong_count(&cfg), 1);
            assert_eq!(rx.try_recv(), Err(TryRecvError::Empty));

            order.lock().unwrap().clear();
            let state = (TapState::new(tx, cfg.clone()), DropProbe(&drops, &order));
            let invalidate = |_: &str| order.lock().unwrap().push("invalidate_port");
            let res = open_tap_once(
                state,
                |p| (!p.is_null()).then_some("port"),
                invalidate,
                |_| Err::<(), ()>(()),
            );
            assert!(matches!(res, Err(TapOpenError::RunloopSourceFailed)));
            assert_eq!(drops.load(Ordering::SeqCst), 2);
            assert_eq!(Arc::strong_count(&cfg), 1);
            assert_eq!(
                *order.lock().unwrap(),
                vec!["invalidate_port", "drop_state"]
            );
            assert_eq!(rx.try_recv(), Err(TryRecvError::Disconnected));
        }
    }
}

#[cfg(target_os = "macos")]
pub use imp::spawn_fn_key_listener;

#[cfg(not(target_os = "macos"))]
pub fn spawn_fn_key_listener(
    _config: std::sync::Arc<super::chord::HotkeyConfig>,
    _on_ptt_down: impl Fn() + Send + 'static,
    _on_ptt_up: impl Fn() + Send + 'static,
    _on_hands_free_toggle: impl Fn() + Send + 'static,
    _on_escape: impl Fn() + Send + 'static,
    _on_dictate: impl Fn(super::chord::Gesture) + Send + 'static,
) {
}
