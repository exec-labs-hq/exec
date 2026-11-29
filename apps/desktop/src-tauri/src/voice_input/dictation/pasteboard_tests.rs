use std::time::Duration;

use objc2_app_kit::{NSPasteboard, NSPasteboardItem, NSPasteboardTypeString};
use objc2_foundation::{NSData, NSString};

use super::imp::{paste_on, write};
use super::Outcome;

const NO_WAIT: Duration = Duration::ZERO;

fn text_of(board: &NSPasteboard) -> Option<String> {
    // SAFETY: an AppKit constant.
    board
        .stringForType(unsafe { NSPasteboardTypeString })
        .map(|text| text.to_string())
}

fn put(board: &NSPasteboard, text: &str) {
    board.clearContents();
    // SAFETY: an AppKit constant.
    assert!(board.setString_forType(&NSString::from_str(text), unsafe { NSPasteboardTypeString }));
}

#[test]
fn the_text_is_on_the_clipboard_while_pasting_and_the_persons_own_comes_back() {
    let board = NSPasteboard::pasteboardWithUniqueName();
    put(&board, "mine");
    let mut seen = None;
    let outcome = paste_on(
        &board,
        "dictated",
        || {
            seen = text_of(&board);
            true
        },
        NO_WAIT,
    );
    assert_eq!(outcome, Outcome::Pasted);
    assert_eq!(
        seen.as_deref(),
        Some("dictated"),
        "the target reads the dictated text"
    );
    assert_eq!(
        text_of(&board).as_deref(),
        Some("mine"),
        "and the person's clipboard is restored"
    );
}

#[test]
fn every_type_the_person_had_copied_comes_back_not_just_the_text() {
    let board = NSPasteboard::pasteboardWithUniqueName();
    let custom = NSString::from_str("com.exec.test-type");
    let item = NSPasteboardItem::new();
    // SAFETY: an AppKit constant.
    assert!(item.setString_forType(&NSString::from_str("mine"), unsafe {
        NSPasteboardTypeString
    }));
    assert!(item.setData_forType(&NSData::with_bytes(b"payload"), &custom));
    assert!(write(&board, vec![item]));
    paste_on(&board, "dictated", || true, NO_WAIT);
    let restored = board
        .dataForType(&custom)
        .expect("the custom type survived");
    assert_eq!(restored.to_vec(), b"payload");
}

#[test]
fn something_copied_while_pasting_is_never_overwritten() {
    let board = NSPasteboard::pasteboardWithUniqueName();
    put(&board, "mine");
    paste_on(
        &board,
        "dictated",
        || {
            put(&board, "copied meanwhile");
            true
        },
        NO_WAIT,
    );
    assert_eq!(text_of(&board).as_deref(), Some("copied meanwhile"));
}

#[test]
fn a_failed_keystroke_still_restores_the_clipboard_and_reports_failure() {
    let board = NSPasteboard::pasteboardWithUniqueName();
    put(&board, "mine");
    assert_eq!(
        paste_on(&board, "dictated", || false, NO_WAIT),
        Outcome::Failed
    );
    assert_eq!(text_of(&board).as_deref(), Some("mine"));
}

#[test]
fn an_empty_clipboard_stays_empty_afterwards() {
    let board = NSPasteboard::pasteboardWithUniqueName();
    board.clearContents();
    assert_eq!(
        paste_on(&board, "dictated", || true, NO_WAIT),
        Outcome::Pasted
    );
    assert_eq!(text_of(&board), None);
}
