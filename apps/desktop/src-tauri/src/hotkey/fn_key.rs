//! Voice keys — a listen-only global watcher for right Option, right Command,
//! and Escape.
//!
//! Why: the requested summon key is one physical modifier key. Modifier-only hotkeys
//! are not registrable through normal accelerator plugins, so the only reliable
//! way to see right Option going down/up is a low-level event tap.
//! How it fits: OS modifier-flag stream → this CGEventTap → a bounded queue →
//! the voice-key worker thread → the press/release closures main.rs hands us →
//! `VoiceInputBridge`.
//!
//! Plain English: this file starts two background threads. One quietly watches
//! for right Option being pressed/released, right Option + right Command, and
//! Escape. It does nothing else. The other does the actual work of reacting.
//! It never blocks or eats keys (listen-only). The tap needs macOS Accessibility
//! permission; without it, macOS refuses to create the tap and we log one line.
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
    use std::cell::Cell;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
    use std::time::Duration;

    use core_foundation::base::TCFType;
    use core_foundation::mach_port::{CFMachPort, CFMachPortRef};
    use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop};
    use core_graphics::event::{
        CGEventField, CGEventMask, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement,
        EventField,
    };
    use core_graphics::sys::CGEventRef;

    /// How long each runloop slice runs before we loop back and re-enable the
    /// tap. macOS disables a tap whose callback is ever too slow; re-enabling
    /// once a second is a cheap, self-healing backstop.
    const RUNLOOP_SLICE: Duration = Duration::from_secs(1);
    /// macOS virtual keycodes for the physical keys Exec cares about.
    const ESCAPE_KEYCODE: i64 = 53;
    const RIGHT_COMMAND_KEYCODE: i64 = 54;
    const RIGHT_OPTION_KEYCODE: i64 = 61;

    /// Raw `CGEventType` discriminants.
    ///
    /// These are compared as `u32` rather than transmuted into the crate's enum
    /// on purpose: macOS may deliver a value outside the enum, and constructing
    /// an invalid discriminant is undefined behaviour.
    const EVENT_KEY_DOWN: u32 = 10;
    const EVENT_FLAGS_CHANGED: u32 = 12;
    const EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
    const EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;

    /// `CGEventFlags` bits for the two modifiers we watch.
    const FLAG_ALTERNATE: u64 = 0x0008_0000;
    const FLAG_COMMAND: u64 = 0x0010_0000;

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

    /// What the tap observed, in the vocabulary the product cares about.
    ///
    /// Deliberately a plain `Copy` enum: it crosses a thread boundary from a
    /// context where allocation is not acceptable.
    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    enum Gesture {
        PushToTalkDown,
        PushToTalkUp,
        HandsFree,
        Escape,
    }

    /// Everything the callback is allowed to touch.
    ///
    /// `Cell` is sound here because the tap callback only ever runs on the tap
    /// thread's runloop, and nothing else holds a reference.
    struct TapState {
        gestures: SyncSender<Gesture>,
        right_option_down: Cell<bool>,
        right_command_down: Cell<bool>,
        ptt_started_this_chord: Cell<bool>,
        handsfree_sent_this_chord: Cell<bool>,
    }

    impl TapState {
        fn new(gestures: SyncSender<Gesture>) -> Self {
            Self {
                gestures,
                right_option_down: Cell::new(false),
                right_command_down: Cell::new(false),
                ptt_started_this_chord: Cell::new(false),
                handsfree_sent_this_chord: Cell::new(false),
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

        let flags = CGEventGetFlags(event);
        let option_held = flags & FLAG_ALTERNATE != 0;
        let command_held = flags & FLAG_COMMAND != 0;
        match keycode {
            RIGHT_OPTION_KEYCODE => {
                if option_held && !state.right_option_down.get() {
                    state.right_option_down.set(true);
                    if state.right_command_down.get() {
                        state.handsfree_sent_this_chord.set(true);
                        state.emit(Gesture::HandsFree);
                    } else {
                        state.ptt_started_this_chord.set(true);
                        state.emit(Gesture::PushToTalkDown);
                    }
                } else if state.right_option_down.get() && !option_held {
                    state.right_option_down.set(false);
                    if state.ptt_started_this_chord.get() && !state.handsfree_sent_this_chord.get()
                    {
                        state.emit(Gesture::PushToTalkUp);
                    }
                    if !state.right_command_down.get() {
                        state.ptt_started_this_chord.set(false);
                        state.handsfree_sent_this_chord.set(false);
                    }
                }
            }
            RIGHT_COMMAND_KEYCODE => {
                if command_held && !state.right_command_down.get() {
                    state.right_command_down.set(true);
                    if state.right_option_down.get() && !state.handsfree_sent_this_chord.get() {
                        state.handsfree_sent_this_chord.set(true);
                        state.emit(Gesture::HandsFree);
                    }
                } else if state.right_command_down.get() && !command_held {
                    state.right_command_down.set(false);
                    if !state.right_option_down.get() {
                        state.ptt_started_this_chord.set(false);
                        state.handsfree_sent_this_chord.set(false);
                    }
                }
            }
            _ => {}
        }
        // Listen-only: never swallow or rewrite the event.
        event
    }

    /// Start the voice-key watcher and its worker.
    pub fn spawn_fn_key_listener<PD, PU, HF, ES>(
        on_ptt_down: PD,
        on_ptt_up: PU,
        on_handsfree: HF,
        on_escape: ES,
    ) where
        PD: Fn() + Send + 'static,
        PU: Fn() + Send + 'static,
        HF: Fn() + Send + 'static,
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
                        Gesture::HandsFree => on_handsfree(),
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
            .spawn(move || run_tap(tx));
        if let Err(error) = tap {
            eprintln!("[hotkey] voice-key tap thread not started: {error}; voice keys disabled");
        }
    }

    /// The tap thread body: build the tap, wire it to this thread's runloop, and
    /// pump the runloop forever. Returns early (thread ends) if macOS refuses
    /// the tap — almost always missing Accessibility permission.
    fn run_tap(gestures: SyncSender<Gesture>) {
        // Handed to CoreGraphics, which keeps this pointer for as long as the tap
        // lives. Reclaiming it while the tap is installed would be a
        // use-after-free the moment a key is pressed, so ownership is released
        // here and taken back only on the path where the tap never existed.
        let state = Box::into_raw(Box::new(TapState::new(gestures)));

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
                "[hotkey] voice-key tap not created (grant Accessibility to enable \
                 right Option / right Command / Escape voice keys)"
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
        eprintln!("[hotkey] voice keys active: hold right Option = PTT, right Option + right Command = hands-free, Escape = end");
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

/// No-op on non-macOS: there is no raw right Option watcher yet.
#[cfg(not(target_os = "macos"))]
pub fn spawn_fn_key_listener<PD, PU, HF, ES>(
    _on_ptt_down: PD,
    _on_ptt_up: PU,
    _on_handsfree: HF,
    _on_escape: ES,
) where
    PD: Fn() + Send + 'static,
    PU: Fn() + Send + 'static,
    HF: Fn() + Send + 'static,
    ES: Fn() + Send + 'static,
{
}
