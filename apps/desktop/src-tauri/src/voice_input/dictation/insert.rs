//! Put dictated text where the person is typing, or say that there is nowhere to put it.
//!
//! Why: this is the only place dictation touches another app, so it is the only place that can
//! lose words or leak them. It pastes only into a text field, never into a password field, and
//! otherwise leaves the words for the person to copy.
//! How it fits: the runner calls [`deliver`] on a blocking thread once a take's text is final.

use std::time::Duration;

use super::model::Delivery;
use super::pasteboard::{self, Outcome};
use super::target::{self, Focus};

/// Long enough for the target to read the clipboard before the person's own is put back.
const SETTLE: Duration = Duration::from_millis(350);
/// Long enough for a browser to build its accessibility tree after being asked to.
const TREE_WAIT: Duration = Duration::from_millis(80);

/// Post a paste only to the captured editable target. Blocks for a few hundred ms.
/// A paste posted to the re-verified target counts as pasted; anything else leaves the text for Copy.
pub fn deliver(
    app: &tauri::AppHandle,
    text: &str,
    cancelled: &std::sync::atomic::AtomicBool,
) -> Delivery {
    let active = || !cancelled.load(std::sync::atomic::Ordering::Acquire);
    deliver_with(
        target::snapshot,
        || {
            target::enable_accessibility();
            std::thread::sleep(TREE_WAIT);
        },
        |paste| pasteboard::paste_with(text, paste, SETTLE),
        |validate| press_paste(app, validate),
        target::secure_input_enabled,
        active,
    )
}

fn deliver_with<T: PartialEq>(
    mut probe: impl FnMut() -> Option<(T, Focus)>,
    mut enable: impl FnMut(),
    mut borrow: impl FnMut(&mut dyn FnMut() -> bool) -> Outcome,
    mut post: impl FnMut(&mut dyn FnMut() -> bool) -> bool,
    secure: impl Fn() -> bool,
    active: impl Fn() -> bool,
) -> Delivery {
    if !active() {
        return Delivery::NoTarget;
    }
    let mut snapshot = probe();
    let mut focus = snapshot.as_ref().map_or(Focus::Absent, |(_, focus)| *focus);
    if matches!(focus, Focus::Absent | Focus::Unknown) {
        enable();
        snapshot = probe();
        focus = snapshot.as_ref().map_or(Focus::Absent, |(_, focus)| *focus);
    }
    if !target::may_paste(focus, secure()) {
        tracing::info!(target: "dictation", focus = ?focus, "no text field to paste into");
        return Delivery::NoTarget;
    }
    if !active() {
        return Delivery::NoTarget;
    }
    let mut allowed = false;
    let outcome = borrow(&mut || {
        post(&mut || {
            allowed = probe().is_some_and(|(identity, focus)| {
                snapshot
                    .as_ref()
                    .is_some_and(|(expected, _)| *expected == identity)
                    && target::may_paste(focus, secure())
                    && active()
            });
            allowed
        })
    });
    if !allowed {
        tracing::info!(target: "dictation", "paste target changed or delivery expired");
        return Delivery::NoTarget;
    }
    match outcome {
        Outcome::Pasted => {
            // macOS gives no insertion receipt. The field was re-checked as the same editable,
            // non-secure target just before posting, which is the strongest signal there is.
            tracing::info!(target: "dictation", "pasted into the focused field");
            Delivery::Inserted
        }
        Outcome::Failed | Outcome::TooLarge => {
            tracing::warn!(target: "dictation", "paste did not happen");
            Delivery::Failed
        }
    }
}

/// Put the text on the clipboard. The Copy button's whole job.
pub fn copy(text: &str) -> bool {
    pasteboard::copy_text(text)
}

#[path = "paste_key.rs"]
mod paste_key;
#[cfg(test)]
use paste_key::key_for_paste;

#[cfg(test)]
#[path = "insert_tests.rs"]
mod tests;

#[cfg(target_os = "macos")]
fn press_paste(app: &tauri::AppHandle, validate: &mut dyn FnMut() -> bool) -> bool {
    use core_graphics::event::{CGEvent, CGEventFlags, CGEventTapLocation};
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};

    let Some(key) = paste_key::on_main_thread(app) else {
        tracing::info!(target: "dictation", "active layout has no paste shortcut");
        return false;
    };
    let Ok(source) = CGEventSource::new(CGEventSourceStateID::HIDSystemState) else {
        return false;
    };
    let Ok(down) = CGEvent::new_keyboard_event(source.clone(), key, true) else {
        return false;
    };
    let Ok(up) = CGEvent::new_keyboard_event(source, key, false) else {
        return false;
    };
    down.set_flags(CGEventFlags::CGEventFlagCommand);
    up.set_flags(CGEventFlags::CGEventFlagCommand);
    if !validate() {
        return false;
    }
    down.post(CGEventTapLocation::HID);
    up.post(CGEventTapLocation::HID);
    true
}

#[cfg(not(target_os = "macos"))]
fn press_paste(_app: &tauri::AppHandle, _validate: &mut dyn FnMut() -> bool) -> bool {
    false
}
