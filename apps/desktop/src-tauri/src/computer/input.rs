//! Mouse and keyboard input posted to the agent display.
//!
//! Callers pass global display points. Every function blocks for a short,
//! bounded time and never runs on the main thread.

mod sequence;

use std::thread;
use std::time::Duration;

/// Pauses that let the target application observe each event in order.
const MOUSE_STEP: Duration = Duration::from_millis(60);
const KEY_STEP: Duration = Duration::from_millis(8);

/// Named keys an agent may press.
const KEYS: &[(&str, u16)] = &[
    ("return", 36),
    ("enter", 36),
    ("tab", 48),
    ("space", 49),
    ("delete", 51),
    ("backspace", 51),
    ("escape", 53),
    ("left", 123),
    ("right", 124),
    ("down", 125),
    ("up", 126),
];

/// The names `key_code` accepts, for an agent-facing error.
pub fn key_names() -> String {
    KEYS.iter()
        .map(|(name, _)| *name)
        .collect::<Vec<_>>()
        .join(", ")
}

/// The virtual key code of a named key, matched case-insensitively.
pub fn key_code(name: &str) -> Option<u16> {
    KEYS.iter()
        .find(|(known, _)| known.eq_ignore_ascii_case(name))
        .map(|(_, code)| *code)
}

#[cfg(target_os = "macos")]
mod native {
    use core_graphics::event::{CGEvent, CGEventTapLocation, CGEventType, CGMouseButton};
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
    use core_graphics::geometry::CGPoint;

    use super::{sequence, thread, KEY_STEP, MOUSE_STEP};
    use crate::computer::window::{self, TargetWindow};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightPostEventAccess() -> bool;
    }

    const NOT_PERMITTED: &str = "Exec needs Accessibility permission to operate apps. Turn it on \
        in System Settings > Privacy & Security > Accessibility, then try again.";
    const NOT_POSTED: &str = "The input could not be sent.";
    #[allow(dead_code)] // Used only by the opt-in C0 directed-input helpers.
    const TARGET_CHANGED: &str = "The target application or window changed.";

    fn source() -> Result<CGEventSource, &'static str> {
        // SAFETY: CGPreflightPostEventAccess has no preconditions and never prompts.
        if !unsafe { CGPreflightPostEventAccess() } {
            return Err(NOT_PERMITTED);
        }
        CGEventSource::new(CGEventSourceStateID::HIDSystemState).map_err(|()| NOT_POSTED)
    }

    pub fn click(
        x: f64,
        y: f64,
        stop: impl Fn() -> Option<&'static str>,
    ) -> Result<(), &'static str> {
        let source = source()?;
        let point = CGPoint::new(x, y);
        let event = |kind| {
            CGEvent::new_mouse_event(source.clone(), kind, point, CGMouseButton::Left)
                .map_err(|()| NOT_POSTED)
        };
        // Allocate the release before posting the press.
        sequence::click(
            event(CGEventType::MouseMoved)?,
            event(CGEventType::LeftMouseDown)?,
            event(CGEventType::LeftMouseUp)?,
            stop,
            |event| {
                event.post(CGEventTapLocation::HID);
                thread::sleep(MOUSE_STEP);
            },
        )
    }

    pub fn type_text(
        text: &str,
        stop: impl Fn() -> Option<&'static str>,
    ) -> Result<(), &'static str> {
        let source = source()?;
        let mut buffer = [0_u8; 4];
        for character in text.chars() {
            let character: &str = character.encode_utf8(&mut buffer);
            let down =
                CGEvent::new_keyboard_event(source.clone(), 0, true).map_err(|()| NOT_POSTED)?;
            let up =
                CGEvent::new_keyboard_event(source.clone(), 0, false).map_err(|()| NOT_POSTED)?;
            down.set_string(character);
            up.set_string(character);
            sequence::pair(down, up, &stop, post_key)?;
        }
        stop().map_or(Ok(()), Err)
    }

    fn post_key(event: CGEvent) {
        event.post(CGEventTapLocation::HID);
        thread::sleep(KEY_STEP);
    }

    pub fn press(code: u16, stop: impl Fn() -> Option<&'static str>) -> Result<(), &'static str> {
        let source = source()?;
        let down =
            CGEvent::new_keyboard_event(source.clone(), code, true).map_err(|()| NOT_POSTED)?;
        let up = CGEvent::new_keyboard_event(source, code, false).map_err(|()| NOT_POSTED)?;
        sequence::pair(down, up, stop, post_key)
    }

    #[allow(dead_code)] // Called only by the opt-in C0 directed-input helpers.
    fn current_target(target: TargetWindow) -> Result<(), &'static str> {
        window::is_current_target(target)
            .then_some(())
            .ok_or(TARGET_CHANGED)
    }

    #[allow(dead_code)] // Called only by the opt-in C0 directed-input helpers.
    fn post_to_target(event: &CGEvent, target: TargetWindow) -> Result<(), &'static str> {
        current_target(target)?;
        event.post_to_pid(target.pid());
        Ok(())
    }

    /// Post a mouse click to one revalidated process without entering the
    /// global HID event stream. C0 only: production calls still use `click`.
    #[allow(dead_code)] // Called only by the opt-in C0 native probe.
    pub fn click_target(target: TargetWindow, x: f64, y: f64) -> Result<(), &'static str> {
        let source = source()?;
        let point = CGPoint::new(x, y);
        for kind in [
            CGEventType::MouseMoved,
            CGEventType::LeftMouseDown,
            CGEventType::LeftMouseUp,
        ] {
            let event = CGEvent::new_mouse_event(source.clone(), kind, point, CGMouseButton::Left)
                .map_err(|()| NOT_POSTED)?;
            post_to_target(&event, target)?;
            thread::sleep(MOUSE_STEP);
        }
        Ok(())
    }

    /// Type text into one revalidated process without relying on foreground
    /// focus. C0 only: production calls still use `type_text`.
    #[allow(dead_code)] // Called only by the opt-in C0 native probe.
    pub fn type_text_target(
        target: TargetWindow,
        text: &str,
        stop: impl Fn() -> Option<&'static str>,
    ) -> Result<(), &'static str> {
        let source = source()?;
        let mut buffer = [0_u8; 4];
        for character in text.chars() {
            if let Some(reason) = stop() {
                return Err(reason);
            }
            let character: &str = character.encode_utf8(&mut buffer);
            for down in [true, false] {
                let event = CGEvent::new_keyboard_event(source.clone(), 0, down)
                    .map_err(|()| NOT_POSTED)?;
                event.set_string(character);
                post_to_target(&event, target)?;
                thread::sleep(KEY_STEP);
            }
        }
        Ok(())
    }

    /// Press a named key in one revalidated process without relying on
    /// foreground focus. C0 only: production calls still use `press`.
    #[allow(dead_code)] // Called only by the opt-in C0 native probe.
    pub fn press_target(target: TargetWindow, code: u16) -> Result<(), &'static str> {
        let source = source()?;
        for down in [true, false] {
            let event =
                CGEvent::new_keyboard_event(source.clone(), code, down).map_err(|()| NOT_POSTED)?;
            post_to_target(&event, target)?;
            thread::sleep(KEY_STEP);
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
#[allow(unused_imports)] // C0 helpers are intentionally not wired to product paths.
pub use native::{click, click_target, press, press_target, type_text, type_text_target};

#[cfg(not(target_os = "macos"))]
const UNSUPPORTED: &str = "Computer use is available on macOS only.";

#[cfg(not(target_os = "macos"))]
pub fn click(
    _x: f64,
    _y: f64,
    _stop: impl Fn() -> Option<&'static str>,
) -> Result<(), &'static str> {
    Err(UNSUPPORTED)
}

#[cfg(not(target_os = "macos"))]
pub fn type_text(
    _text: &str,
    _stop: impl Fn() -> Option<&'static str>,
) -> Result<(), &'static str> {
    Err(UNSUPPORTED)
}

#[cfg(not(target_os = "macos"))]
pub fn press(_code: u16, _stop: impl Fn() -> Option<&'static str>) -> Result<(), &'static str> {
    Err(UNSUPPORTED)
}

#[cfg(not(target_os = "macos"))]
pub fn click_target(
    _target: crate::computer::window::TargetWindow,
    _x: f64,
    _y: f64,
) -> Result<(), &'static str> {
    Err(UNSUPPORTED)
}

#[cfg(not(target_os = "macos"))]
pub fn type_text_target(
    _target: crate::computer::window::TargetWindow,
    _text: &str,
    _stop: impl Fn() -> Option<&'static str>,
) -> Result<(), &'static str> {
    Err(UNSUPPORTED)
}

#[cfg(not(target_os = "macos"))]
pub fn press_target(
    _target: crate::computer::window::TargetWindow,
    _code: u16,
) -> Result<(), &'static str> {
    Err(UNSUPPORTED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn named_keys_resolve_case_insensitively() {
        assert_eq!(key_code("Return"), Some(36));
        assert_eq!(key_code("ESCAPE"), Some(53));
        assert_eq!(key_code("cmd+a"), None);
        assert!(key_names().contains("backspace"));
    }
}
