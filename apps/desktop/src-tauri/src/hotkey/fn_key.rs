//! fn (Globe) summon key — a listen-only global watcher for the macOS fn key.
//!
//! Why: the standard ⌥Space accelerator (the global-shortcut plugin) is
//! swallowed on some machines by other utilities or keyboard layouts — the
//! original "hotkey does nothing" bug report. The fn (🌐) key is a second,
//! independent way to summon Vox, and it is unreachable through any shortcut
//! plugin: fn is a raw modifier FLAG, not a key chord, so it never appears as
//! a registrable accelerator. The only way to see it is a low-level event tap.
//! How it fits: OS modifier-flag stream → this CGEventTap → the press/release
//! closures main.rs hands us (they drive the SAME hold ceremony / `HoldTracker`
//! the accelerator uses) → `SidecarBridge`.
//!
//! Plain English: this file starts one background thread that quietly watches
//! for the fn key going down and coming up. It never blocks or eats the key
//! (listen-only) — it just tells main.rs "fn pressed" / "fn released", and
//! main.rs runs the exact same tap-vs-hold stopwatch it runs for ⌥Space. The
//! tap needs macOS Accessibility permission; without it, macOS refuses to
//! create the tap and we log one line and give up quietly (⌥Space still works).

// --- macOS implementation ------------------------------------------------------

#[cfg(target_os = "macos")]
mod imp {
    use std::cell::Cell;
    use std::time::Duration;

    use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop};
    use core_graphics::event::{
        CGEventFlags, CGEventTap, CGEventTapLocation, CGEventTapOptions, CGEventTapPlacement,
        CGEventType,
    };

    /// How long each runloop slice runs before we loop back and re-enable the
    /// tap. macOS disables a tap whose callback is ever too slow; re-enabling
    /// once a second is a cheap, self-healing backstop (our callback only sets
    /// a flag and calls a closure, so a real timeout is unlikely).
    const RUNLOOP_SLICE: Duration = Duration::from_secs(1);

    /// Start the fn-key watcher on its own thread. `on_press`/`on_release` are
    /// invoked on the rising/falling edge of the fn flag — main.rs points them
    /// at the shared hold ceremony. Never blocks the caller; the thread lives
    /// for the app's lifetime.
    pub fn spawn_fn_key_listener<P, R>(on_press: P, on_release: R)
    where
        P: Fn() + Send + 'static,
        R: Fn() + Send + 'static,
    {
        std::thread::Builder::new()
            .name("fn-key-tap".into())
            .spawn(move || run_tap(on_press, on_release))
            .expect("spawn fn-key tap thread");
    }

    /// The thread body: build the tap, wire it to this thread's runloop, and
    /// pump the runloop forever. Returns early (thread ends) if macOS refuses
    /// the tap — almost always missing Accessibility permission.
    fn run_tap<P, R>(on_press: P, on_release: R)
    where
        P: Fn() + Send + 'static,
        R: Fn() + Send + 'static,
    {
        // Debounce the fn FLAG into press/release edges. FlagsChanged fires on
        // every modifier change, so we compare against the last known fn state
        // and only fire a closure when fn itself flipped. `Cell` gives the
        // `Fn` callback interior mutability (it runs single-threaded on this
        // runloop, so no lock is needed).
        let fn_was_down = Cell::new(false);
        let callback = move |_proxy, etype, event: &core_graphics::event::CGEvent| {
            // macOS tells us out-of-band when it disabled the tap; the outer
            // loop re-enables it, so here we just pass the notification through.
            if matches!(
                etype,
                CGEventType::TapDisabledByTimeout | CGEventType::TapDisabledByUserInput
            ) {
                return None;
            }
            let fn_down = event
                .get_flags()
                .contains(CGEventFlags::CGEventFlagSecondaryFn);
            if fn_down && !fn_was_down.get() {
                fn_was_down.set(true);
                on_press();
            } else if !fn_down && fn_was_down.get() {
                fn_was_down.set(false);
                on_release();
            }
            None // listen-only: never swallow or rewrite the event
        };

        // ListenOnly + HID location = a passive observer at the lowest level;
        // it cannot alter or block the key, only watch it.
        let tap = match CGEventTap::new(
            CGEventTapLocation::HID,
            CGEventTapPlacement::HeadInsertEventTap,
            CGEventTapOptions::ListenOnly,
            vec![CGEventType::FlagsChanged],
            callback,
        ) {
            Ok(tap) => tap,
            Err(()) => {
                eprintln!(
                    "[hotkey] fn-key tap not created (grant Accessibility to enable the \
                     fn/🌐 summon key); ⌥Space is unaffected"
                );
                return;
            }
        };

        let source = match tap.mach_port.create_runloop_source(0) {
            Ok(s) => s,
            Err(()) => {
                eprintln!("[hotkey] fn-key runloop source failed; fn summon disabled");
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
        eprintln!("[hotkey] fn (🌐) summon key active");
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
// The fn/Globe key is a macOS concept; elsewhere the accelerator is the only
// summon source. The signature matches so main.rs wires it unconditionally.

/// No-op on non-macOS: there is no fn key to watch.
#[cfg(not(target_os = "macos"))]
pub fn spawn_fn_key_listener<P, R>(_on_press: P, _on_release: R)
where
    P: Fn() + Send + 'static,
    R: Fn() + Send + 'static,
{
}
