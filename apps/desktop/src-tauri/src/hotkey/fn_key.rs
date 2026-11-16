//! Voice keys - a listen-only global watcher for the chosen pair of right-hand modifiers and
//! Escape.
//!
//! Why: the requested summon keys are physical modifier keys. Modifier-only hotkeys
//! are not registrable through normal accelerator plugins, so the only reliable
//! way to see a modifier going down/up is a low-level event tap. Which key counts, and what
//! a press means, is decided by the safe state machine in `chord.rs`.
//! How it fits: OS modifier-flag stream → this CGEventTap → a bounded queue →
//! the voice-key worker thread → the press/release closures main.rs hands us →
//! `VoiceInputBridge`.
//!
//! Plain English: this file starts two background threads. One quietly watches
//! for the chosen keys being pressed/released, and Escape. It does nothing else. The other does the actual work of reacting.
//! It never blocks or eats keys (listen-only). A listen-only tap needs the macOS Input
//! Monitoring permission; without it, macOS refuses to create the tap and we log one line.
//!
//! # Two rules this file exists to enforce
//!
//! 1. **The tap callback runs on the OS input path.** macOS gives it roughly one
//!    second before declaring the tap unresponsive and disabling it. So the
//!    callback only reads key state and hands a small value to a queue. Every
//!    slow thing — window calls, IPC, async spawns — happens on the worker.
//! 2. **The callback is `extern "C"`, so a panic there aborts the process.**
//!    Rust cannot unwind into C. The callback therefore touches no lock that can
//!    be poisoned, allocates nothing, and never dereferences a pointer macOS may
//!    hand us as null.
//!
//! Both rules were learned the hard way: blocking main-thread calls in the
//! callback let macOS time the tap out, and the tap-disabled notification
//! arrives with a null event pointer that the safe wrapper asserted on, turning
//! a recoverable hiccup into `SIGABRT`.

// --- macOS implementation ------------------------------------------------------

#[cfg(target_os = "macos")]
mod imp {
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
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

    use super::super::chord::{Chord, Gesture, HotkeyConfig};

    /// How long each runloop slice runs before we loop back and re-enable the
    /// tap. macOS disables a tap whose callback is ever too slow; re-enabling
    /// once a second is a cheap, self-healing backstop.
    const RUNLOOP_SLICE: Duration = Duration::from_secs(1);
    /// macOS virtual keycode for Escape. Modifier keycodes live with the state machine.
    const ESCAPE_KEYCODE: i64 = 53;

    /// Raw `CGEventType` discriminants.
    ///
    /// These are compared as `u32` rather than transmuted into the crate's enum
    /// on purpose: macOS may deliver a value outside the enum, and constructing
    /// an invalid discriminant is undefined behaviour.
    const EVENT_KEY_DOWN: u32 = 10;
    const EVENT_FLAGS_CHANGED: u32 = 12;
    const EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
    const EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;

    /// Diagnostics the callback may touch: counters only.
    ///
    /// Logging from the callback would mean allocating and writing to stderr,
    /// which is a pipe under `make dev` and blocks when full. Both are IO on the
    /// OS input path, which is the exact hazard this file exists to avoid. The
    /// tap thread reports these between runloop slices instead.
    static TAP_DISABLES: AtomicU64 = AtomicU64::new(0);
    static DROPPED_GESTURES: AtomicU64 = AtomicU64::new(0);

    /// Depth of the hand-off queue between the tap and the worker.
    ///
    /// Gestures are a human pressing keys, so a handful of slots is generous. The
    /// bound is what guarantees a stalled worker can never stall the input path:
    /// the tap drops rather than waits.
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
        /// Read a field without taking ownership of the event, which is what
        /// keeps this path free of retain/release bookkeeping.
        fn CGEventGetIntegerValueField(event: CGEventRef, field: CGEventField) -> i64;
        fn CGEventGetFlags(event: CGEventRef) -> u64;
    }

    type TapCallback = unsafe extern "C" fn(
        proxy: *const c_void,
        etype: u32,
        event: CGEventRef,
        user_info: *mut c_void,
    ) -> CGEventRef;

    /// Everything the callback is allowed to touch.
    ///
    /// `RefCell` is sound here because the tap callback only ever runs on the tap thread's
    /// runloop and nothing else holds a reference. The config is two atomics, so reading it
    /// can neither block nor poison.
    struct TapState {
        gestures: SyncSender<Gesture>,
        config: Arc<HotkeyConfig>,
        chord: RefCell<Chord>,
    }

    impl TapState {
        fn new(gestures: SyncSender<Gesture>, config: Arc<HotkeyConfig>) -> Self {
            Self {
                gestures,
                config,
                chord: RefCell::new(Chord::default()),
            }
        }

        /// Hand one gesture to the worker, never blocking the input path.
        ///
        /// A full queue means the worker is wedged. Dropping the gesture keeps
        /// the tap responsive, which is strictly better than being disabled by
        /// macOS for being slow.
        fn emit(&self, gesture: Gesture) {
            match self.gestures.try_send(gesture) {
                Ok(()) => {}
                Err(TrySendError::Full(_)) => {
                    DROPPED_GESTURES.fetch_add(1, Ordering::Relaxed);
                }
                Err(TrySendError::Disconnected(_)) => {}
            }
        }
    }

    /// The event tap callback. Runs on the OS input path; see the module notes.
    ///
    /// # Safety
    /// Registered with `CGEventTapCreate` and invoked only by CoreGraphics.
    /// `user_info` is the `TapState` whose ownership `run_tap` releases to
    /// CoreGraphics, and `event` is treated as possibly null because macOS passes
    /// null with the tap-disabled notifications.
    unsafe extern "C" fn tap_callback(
        _proxy: *const c_void,
        etype: u32,
        event: CGEventRef,
        user_info: *mut c_void,
    ) -> CGEventRef {
        // Out-of-band notifications carry no event. The runloop below re-enables
        // the tap on its next slice, so there is nothing to do but return.
        if etype == EVENT_TAP_DISABLED_BY_TIMEOUT || etype == EVENT_TAP_DISABLED_BY_USER_INPUT {
            TAP_DISABLES.fetch_add(1, Ordering::Relaxed);
            return event;
        }
        // Belt and braces: never dereference an event macOS did not give us.
        if event.is_null() || user_info.is_null() {
            return event;
        }
        let state = &*(user_info as *const TapState);

        let keycode = CGEventGetIntegerValueField(event, EventField::KEYBOARD_EVENT_KEYCODE);
        if etype == EVENT_KEY_DOWN {
            if keycode == ESCAPE_KEYCODE {
                state.emit(Gesture::Escape);
            }
            return event;
        }
        if etype != EVENT_FLAGS_CHANGED {
            return event;
        }

        // `try_borrow_mut`, not `borrow_mut`: a panic here would abort the process across the
        // C boundary. The callback is never re-entered, so a failed borrow means "skip".
        if let Ok(mut chord) = state.chord.try_borrow_mut() {
            let release = chord.reconfigure(state.config.keys());
            if let Some(gesture) = release {
                state.emit(gesture);
            }
            if let Some(gesture) = chord.on_flags(keycode, CGEventGetFlags(event)) {
                state.emit(gesture);
            }
        }
        // Listen-only: never swallow or rewrite the event.
        event
    }

    /// Start the voice-key watcher and its worker. `config` is read on every key event, so a
    /// change to the chosen keys applies at once without restarting the tap.
    pub fn spawn_fn_key_listener<PD, PU, HT, ES>(
        config: Arc<HotkeyConfig>,
        on_ptt_down: PD,
        on_ptt_up: PU,
        on_hands_free_toggle: HT,
        on_escape: ES,
    ) where
        PD: Fn() + Send + 'static,
        PU: Fn() + Send + 'static,
        HT: Fn() + Send + 'static,
        ES: Fn() + Send + 'static,
    {
        let (tx, rx) = sync_channel::<Gesture>(GESTURE_QUEUE_DEPTH);

        // The worker owns every slow operation: window calls, bridge calls, and
        // async spawns. It is an ordinary Rust thread, so a panic here ends the
        // worker rather than the process.
        let worker = std::thread::Builder::new()
            .name("exec-voice-key-worker".into())
            .spawn(move || {
                while let Ok(gesture) = rx.recv() {
                    match gesture {
                        Gesture::PushToTalkDown => on_ptt_down(),
                        Gesture::PushToTalkUp => on_ptt_up(),
                        Gesture::HandsFreeToggle => on_hands_free_toggle(),
                        Gesture::Escape => on_escape(),
                    }
                }
            });
        if let Err(error) = worker {
            eprintln!("[hotkey] voice-key worker not started: {error}; voice keys disabled");
            return;
        }

        let tap = std::thread::Builder::new()
            .name("exec-voice-key-tap".into())
            .spawn(move || run_tap(tx, config));
        if let Err(error) = tap {
            eprintln!("[hotkey] voice-key tap thread not started: {error}; voice keys disabled");
        }
    }

    /// The tap thread body: build the tap, wire it to this thread's runloop, and
    /// pump the runloop forever. Returns early (thread ends) if macOS refuses
    /// the tap — almost always missing Accessibility permission.
    fn run_tap(gestures: SyncSender<Gesture>, config: Arc<HotkeyConfig>) {
        // Handed to CoreGraphics, which keeps this pointer for as long as the tap
        // lives. Reclaiming it while the tap is installed would be a
        // use-after-free the moment a key is pressed, so ownership is released
        // here and taken back only on the path where the tap never existed.
        let starting_keys = config.keys().label();
        let state = Box::into_raw(Box::new(TapState::new(gestures, config)));

        let event_mask: CGEventMask = (1 << EVENT_FLAGS_CHANGED) | (1 << EVENT_KEY_DOWN);

        // SAFETY: the callback matches the signature CoreGraphics expects, and
        // `state` stays alive for as long as the tap can call back into it.
        let mach_port = unsafe {
            CGEventTapCreate(
                CGEventTapLocation::HID,
                CGEventTapPlacement::HeadInsertEventTap,
                // ListenOnly = a passive observer; it cannot alter or block keys.
                CGEventTapOptions::ListenOnly,
                event_mask,
                tap_callback,
                state as *mut c_void,
            )
        };
        if mach_port.is_null() {
            // No tap exists, so nothing holds the pointer. Reclaiming it drops the
            // sender, which lets the worker observe the disconnect and retire
            // instead of parking on an empty queue for the process lifetime.
            // SAFETY: `state` came from `Box::into_raw` and has no other owner.
            drop(unsafe { Box::from_raw(state) });
            eprintln!(
                "[hotkey] voice-key tap not created (grant Input Monitoring to enable the \
                 voice keys and Escape)"
            );
            return;
        }
        // SAFETY: CGEventTapCreate returned a +1 CFMachPort, which this adopts.
        let mach_port = unsafe { CFMachPort::wrap_under_create_rule(mach_port) };

        let source = match mach_port.create_runloop_source(0) {
            Ok(source) => source,
            Err(()) => {
                eprintln!("[hotkey] voice-key runloop source failed; voice keys disabled");
                return;
            }
        };
        let runloop = CFRunLoop::get_current();
        // SAFETY: `kCFRunLoopDefaultMode` is an extern C static; referencing it
        // is the only reason these calls need `unsafe`.
        unsafe {
            runloop.add_source(&source, kCFRunLoopDefaultMode);
            CGEventTapEnable(mach_port.as_concrete_TypeRef(), true);
        }
        eprintln!("[hotkey] voice keys active: hold {starting_keys} = PTT, Escape = end");
        let mut reported_disables = 0_u64;
        let mut reported_drops = 0_u64;
        loop {
            // Re-enable each slice: harmless when already enabled, and the
            // self-heal if macOS ever disabled the tap.
            unsafe {
                CGEventTapEnable(mach_port.as_concrete_TypeRef(), true);
                CFRunLoop::run_in_mode(kCFRunLoopDefaultMode, RUNLOOP_SLICE, false);
            }
            // Safe to log here: this is between callbacks, so a slow stderr
            // delays a re-enable rather than stalling the OS input path.
            let disables = TAP_DISABLES.load(Ordering::Relaxed);
            if disables != reported_disables {
                eprintln!(
                    "[hotkey] voice-key tap was disabled by macOS {} time(s); re-enabled",
                    disables - reported_disables
                );
                reported_disables = disables;
            }
            let drops = DROPPED_GESTURES.load(Ordering::Relaxed);
            if drops != reported_drops {
                eprintln!(
                    "[hotkey] dropped {} voice gesture(s): the worker is not keeping up",
                    drops - reported_drops
                );
                reported_drops = drops;
            }
        }
    }
}

#[cfg(target_os = "macos")]
pub use imp::spawn_fn_key_listener;

// --- non-macOS stub ------------------------------------------------------------
// The raw modifier watcher is macOS-only today. The signature matches so
// main.rs wires it unconditionally.

/// No-op on non-macOS: there is no raw right-hand modifier watcher yet.
#[cfg(not(target_os = "macos"))]
pub fn spawn_fn_key_listener(
    _config: std::sync::Arc<super::chord::HotkeyConfig>,
    _on_ptt_down: impl Fn() + Send + 'static,
    _on_ptt_up: impl Fn() + Send + 'static,
    _on_hands_free_toggle: impl Fn() + Send + 'static,
    _on_escape: impl Fn() + Send + 'static,
) {
}
