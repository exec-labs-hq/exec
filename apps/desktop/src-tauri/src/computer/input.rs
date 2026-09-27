//! Mouse and keyboard input posted to the agent display.
//!
//! Callers pass global display points. Every function blocks for a short,
//! bounded time and never runs on the main thread.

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

    use super::{thread, KEY_STEP, MOUSE_STEP};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightPostEventAccess() -> bool;
    }

    const NOT_PERMITTED: &str = "Exec needs Accessibility permission to operate apps. Turn it on \
        in System Settings > Privacy & Security > Accessibility, then try again.";
    const NOT_POSTED: &str = "The input could not be sent.";

    fn source() -> Result<CGEventSource, &'static str> {
        // SAFETY: CGPreflightPostEventAccess has no preconditions and never prompts.
        if !unsafe { CGPreflightPostEventAccess() } {
            return Err(NOT_PERMITTED);
        }
        CGEventSource::new(CGEventSourceStateID::HIDSystemState).map_err(|()| NOT_POSTED)
    }

    pub fn click(x: f64, y: f64) -> Result<(), &'static str> {
        let source = source()?;
        let point = CGPoint::new(x, y);
        for kind in [
            CGEventType::MouseMoved,
            CGEventType::LeftMouseDown,
            CGEventType::LeftMouseUp,
        ] {
            CGEvent::new_mouse_event(source.clone(), kind, point, CGMouseButton::Left)
                .map_err(|()| NOT_POSTED)?
                .post(CGEventTapLocation::HID);
            thread::sleep(MOUSE_STEP);
        }
        Ok(())
    }

    /// Type `text` one character at a time. Stops before the next character
    /// once `stop` returns a reason, and returns that reason.
    pub fn type_text(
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
                event.post(CGEventTapLocation::HID);
                thread::sleep(KEY_STEP);
            }
        }
        Ok(())
    }

    pub fn press(code: u16) -> Result<(), &'static str> {
        let source = source()?;
        for down in [true, false] {
            CGEvent::new_keyboard_event(source.clone(), code, down)
                .map_err(|()| NOT_POSTED)?
                .post(CGEventTapLocation::HID);
            thread::sleep(KEY_STEP);
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
pub use native::{click, press, type_text};

#[cfg(not(target_os = "macos"))]
const UNSUPPORTED: &str = "Computer use is available on macOS only.";

#[cfg(not(target_os = "macos"))]
pub fn click(_x: f64, _y: f64) -> Result<(), &'static str> {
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
pub fn press(_code: u16) -> Result<(), &'static str> {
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
