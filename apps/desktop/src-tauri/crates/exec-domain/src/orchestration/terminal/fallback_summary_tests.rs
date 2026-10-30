//! What a lead is told when a terminal worker ends without reporting.

use super::{exit_summary, extract_fallback_summary};

const EMPTY: &str = "Terminal worker exited without output.";

#[test]
fn spinner_frames_are_not_part_of_the_summary() {
    let screen = "error: disk full\n\u{289f}  Running\n\u{287f}  Running c\n\u{28bf}  Running co";
    assert_eq!(extract_fallback_summary(screen), "error: disk full");
}

/// A TUI redraws its spinner by backspacing over the last frame, so each frame arrives led by
/// backspaces ("\b\b\b\u{28fb}  Rea"). Backspace is a control character, not whitespace.
#[test]
fn spinner_frames_led_by_backspaces_are_not_part_of_the_summary() {
    let screen =
        "Reading file..\n\u{8}\u{8}\u{8}\u{28fb}  Rea\n\u{8}\u{8}\u{28ef}  Re\nI'm focused";
    assert_eq!(
        extract_fallback_summary(screen),
        "Reading file..\nI'm focused"
    );
}

#[test]
fn a_flood_of_spinner_frames_does_not_push_real_output_out_of_the_tail() {
    let frames = "\u{28fb}  Running command...\n".repeat(60);
    let screen = format!("error: disk full\n{frames}");
    assert_eq!(extract_fallback_summary(&screen), "error: disk full");
}

#[test]
fn a_screen_of_only_spinner_frames_reads_as_no_output() {
    assert_eq!(
        extract_fallback_summary("\u{289f}  Running\n\u{287f}  Running c"),
        EMPTY
    );
}

#[test]
fn ordinary_output_is_left_exactly_as_it_was() {
    assert_eq!(
        extract_fallback_summary("one\n two \nthree"),
        "one\ntwo\nthree"
    );
    assert_eq!(extract_fallback_summary("  \n"), EMPTY);
}

#[test]
fn a_braille_glyph_inside_a_line_is_ordinary_text() {
    let line = "progress \u{28ff} done";
    assert_eq!(extract_fallback_summary(line), line);
}

#[test]
fn a_failed_exit_says_how_the_worker_ended_before_what_it_printed() {
    let shown = exit_summary(Some(137), "error: disk full");
    assert_eq!(
        shown,
        "The agent exited with code 137 before it reported.\n\nerror: disk full"
    );
}

#[test]
fn a_signalled_worker_is_described_as_stopped_not_as_having_an_exit_code() {
    let shown = exit_summary(None, "error: disk full");
    assert!(
        shown.starts_with("The agent was stopped before it reported."),
        "{shown}"
    );
    assert!(shown.ends_with("error: disk full"), "{shown}");
}

#[test]
fn a_failed_exit_with_nothing_on_screen_is_just_the_reason() {
    assert_eq!(
        exit_summary(Some(1), "\u{289f}  Running"),
        "The agent exited with code 1 before it reported."
    );
}

#[test]
fn a_clean_exit_is_only_the_screen() {
    assert_eq!(exit_summary(Some(0), "all done"), "all done");
    assert_eq!(exit_summary(Some(0), ""), EMPTY);
}

#[test]
fn a_failed_exit_drops_redraw_fragments_but_keeps_real_lines() {
    // Fragments seen from a real agent whose cursor-addressed redraws were flattened to text.
    let screen = "ding file...\nool...\n\u{25cf}\nol\nl.\n\u{25cb}\nCa\nerror: disk full";
    assert_eq!(
        exit_summary(Some(1), screen),
        "The agent exited with code 1 before it reported.\n\nding file...\nerror: disk full"
    );
    assert_eq!(
        exit_summary(None, "ool...\n\u{25cf}"),
        "The agent was stopped before it reported."
    );
}

#[test]
fn a_clean_exit_keeps_short_lines_because_they_may_be_the_whole_answer() {
    assert_eq!(exit_summary(Some(0), "ok\n42"), "ok\n42");
}
