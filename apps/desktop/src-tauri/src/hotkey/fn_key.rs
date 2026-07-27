//! Voice keys — a listen-only global watcher for right Option, right Command,
//! and Escape.
//!
//! Why: the requested summon key is one physical modifier key. Modifier-only hotkeys
//! are not registrable through normal accelerator plugins, so the only reliable
//! way to see right Option going down/up is a low-level event tap.
//! How it fits: OS modifier-flag stream → this CGEventTap → the press/release
//! closures main.rs hands us → `SidecarBridge`.
//!
//! Plain English: this file starts one background thread that quietly watches
//! for right Option being pressed/released, right Option + right Command, and
//! Escape. It never blocks or eats keys (listen-only); it just tells main.rs
//! which voice gesture happened. The tap needs macOS Accessibility permission;
//! without it, macOS refuses to create the tap and we log one line.

// --- macOS implementation ------------------------------------------------------

#[cfg(target_os = "macos")]
mod imp {
    use std::cell::Cell;
    use std::time::Duration;

    use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop};
    use core_graphics::event::{
        CGEventFlags, CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement,
        CGEventType, EventField,
    };

    /// How long each runloop slice runs before we loop back and re-enable the
    /// tap. macOS disables a tap whose callback is ever too slow; re-enabling
    /// once a second is a cheap, self-healing backstop (our callback only sets
    /// a flag and calls a closure, so a real timeout is unlikely).
    const RUNLOOP_SLICE: Duration = Duration::from_secs(1);
    /// macOS virtual keycodes for the physical keys Exec cares about.
    const ESCAPE_KEYCODE: i64 = 53;
    const RIGHT_COMMAND_KEYCODE: i64 = 54;
    const RIGHT_OPTION_KEYCODE: i64 = 61;

    /// Start the voice-key watcher on its own thread. `on_keys(right_option,
    /// right_command)` fires on every change to either voice modifier with their
    /// current held-state — the onboarding wizard uses it to light each keycap as
    /// it's physically pressed (one by one). It carries no gesture meaning.
    pub fn spawn_fn_key_listener<PD, PU, HF, ES, KC>(
        on_ptt_down: PD,
        on_ptt_up: PU,
        on_handsfree: HF,
        on_escape: ES,
        on_keys: KC,
    ) where
        PD: Fn() + Send + 'static,
        PU: Fn() + Send + 'static,
        HF: Fn() + Send + 'static,
        ES: Fn() + Send + 'static,
        KC: Fn(bool, bool) + Send + 'static,
    {
        std::thread::Builder::new()
            .name("exec-voice-key-tap".into())
            .spawn(move || run_tap(on_ptt_down, on_ptt_up, on_handsfree, on_escape, on_keys))
            .expect("spawn voice-key tap thread");
    }

    /// The thread body: build the tap, wire it to this thread's runloop, and
    /// pump the runloop forever. Returns early (thread ends) if macOS refuses
    /// the tap — almost always missing Accessibility permission.
    fn run_tap<PD, PU, HF, ES, KC>(
        on_ptt_down: PD,
        on_ptt_up: PU,
        on_handsfree: HF,
        on_escape: ES,
        on_keys: KC,
    ) where
        PD: Fn() + Send + 'static,
        PU: Fn() + Send + 'static,
        HF: Fn() + Send + 'static,
        ES: Fn() + Send + 'static,
        KC: Fn(bool, bool) + Send + 'static,
    {
        // Debounce the physical modifiers into semantic voice gestures. The
        // callback runs on this runloop only, so `Cell` is enough.
        let right_option_was_down = Cell::new(false);
        let right_command_was_down = Cell::new(false);
        let ptt_started_this_chord = Cell::new(false);
        let handsfree_sent_this_chord = Cell::new(false);
        let callback = move |_proxy, etype, event: &core_graphics::event::CGEvent| {
            // macOS tells us out-of-band when it disabled the tap; the outer
            // loop re-enables it, so here we just pass the notification through.
            if matches!(
                etype,
                CGEventType::TapDisabledByTimeout | CGEventType::TapDisabledByUserInput
            ) {
                return None;
            }
            let keycode = event.get_integer_value_field(EventField::KEYBOARD_EVENT_KEYCODE);
            if matches!(etype, CGEventType::KeyDown) && keycode == ESCAPE_KEYCODE {
                on_escape();
                return None;
            }
            if !matches!(etype, CGEventType::FlagsChanged) {
                return None;
            }
            let flags = event.get_flags();
            let option_flag = flags.contains(CGEventFlags::CGEventFlagAlternate);
            let command_flag = flags.contains(CGEventFlags::CGEventFlagCommand);
            match keycode {
                RIGHT_OPTION_KEYCODE => {
                    if option_flag && !right_option_was_down.get() {
                        right_option_was_down.set(true);
                        if right_command_was_down.get() {
                            handsfree_sent_this_chord.set(true);
                            on_handsfree();
                        } else {
                            ptt_started_this_chord.set(true);
                            on_ptt_down();
                        }
                    } else if right_option_was_down.get() && !option_flag {
                        right_option_was_down.set(false);
                        if ptt_started_this_chord.get() && !handsfree_sent_this_chord.get() {
                            on_ptt_up();
                        }
                        if !right_command_was_down.get() {
                            ptt_started_this_chord.set(false);
                            handsfree_sent_this_chord.set(false);
                        }
                    }
                    // Mirror the two keys' held-state to the UI (onboarding keycaps).
                    on_keys(right_option_was_down.get(), right_command_was_down.get());
                }
                RIGHT_COMMAND_KEYCODE => {
                    if command_flag && !right_command_was_down.get() {
                        right_command_was_down.set(true);
                        if right_option_was_down.get() && !handsfree_sent_this_chord.get() {
                            handsfree_sent_this_chord.set(true);
                            on_handsfree();
                        }
                    } else if right_command_was_down.get() && !command_flag {
                        right_command_was_down.set(false);
                        if !right_option_was_down.get() {
                            ptt_started_this_chord.set(false);
                            handsfree_sent_this_chord.set(false);
                        }
                    }
                    // Mirror the two keys' held-state to the UI (onboarding keycaps).
                    on_keys(right_option_was_down.get(), right_command_was_down.get());
                }
                _ => {}
            }
            None // listen-only: never swallow or rewrite the event
        };

        // ListenOnly + HID location = a passive observer at the lowest level;
        // it cannot alter or block the key, only watch it.
        let tap = match CGEventTap::new(
            CGEventTapLocation::HID,
            CGEventTapPlacement::HeadInsertEventTap,
            CGEventTapOptions::ListenOnly,
            vec![CGEventType::FlagsChanged, CGEventType::KeyDown],
            callback,
        ) {
            Ok(tap) => tap,
            Err(()) => {
                eprintln!(
                    "[hotkey] voice-key tap not created (grant Accessibility to enable \
                     right Option / right Command / Escape voice keys)"
                );
                return;
            }
        };

        let source = match tap.mach_port.create_runloop_source(0) {
            Ok(s) => s,
            Err(()) => {
                eprintln!("[hotkey] voice-key runloop source failed; voice keys disabled");
                return;
            }
        };
        let runloop = CFRunLoop::get_current();
        // kCFRunLoopDefaultMode is an extern C static; referencing it is the
        // only reason these two calls need `unsafe`.
        unsafe {
            runloop.add_source(&source, kCFRunLoopDefaultMode);
        }
        tap.enable();
        eprintln!("[hotkey] voice keys active: hold right Option = PTT, right Option + right Command = hands-free, Escape = end");
        loop {
            // Re-enable each slice: harmless when already enabled, and the
            // self-heal if macOS ever disabled the tap after a slow callback.
            tap.enable();
            unsafe {
                CFRunLoop::run_in_mode(kCFRunLoopDefaultMode, RUNLOOP_SLICE, false);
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
pub fn spawn_fn_key_listener<PD, PU, HF, ES, KC>(
    _on_ptt_down: PD,
    _on_ptt_up: PU,
    _on_handsfree: HF,
    _on_escape: ES,
    _on_keys: KC,
) where
    PD: Fn() + Send + 'static,
    PU: Fn() + Send + 'static,
    HF: Fn() + Send + 'static,
    ES: Fn() + Send + 'static,
    KC: Fn(bool, bool) + Send + 'static,
{
}
