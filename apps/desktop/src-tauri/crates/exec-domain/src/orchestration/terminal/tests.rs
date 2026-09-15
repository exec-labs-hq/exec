use super::classifier::strip_ansi;
use super::{classify, settlement_from_exit, Activity, ScreenTail};

#[test]
fn ansi_is_stripped_to_plain_text() {
    let raw = "\u{1b}[2K\u{1b}[31mhello\u{1b}[0m\r\nworld";
    assert_eq!(strip_ansi(raw), "hello\nworld");
}

#[test]
fn a_busy_indicator_is_read_as_working_even_with_other_noise() {
    let screen = "› do the thing\nrunning tests\nesc to interrupt";
    assert_eq!(classify("codex", screen), Some(Activity::Working));
}

#[test]
fn codex_idle_composer_is_the_only_thing_that_reports_idle() {
    let idle = "\u{203a} \n gpt-5-codex · ~/repo";
    assert_eq!(classify("codex", idle), Some(Activity::Idle));
    // A pause with no marker is not idle.
    assert_eq!(classify("codex", "compiling..."), None);
}

#[test]
fn a_permission_prompt_is_waiting_input_for_any_agent() {
    let screen = "Do you want to proceed? (y/n)";
    assert_eq!(classify("codex", screen), Some(Activity::WaitingInput));
    assert_eq!(
        classify("some_other_cli", screen),
        Some(Activity::WaitingInput)
    );
}

#[test]
fn an_unknown_agent_never_gets_a_guessed_idle_state() {
    assert_eq!(classify("mystery_cli", "$ \nready"), None);
}

#[test]
fn exit_code_maps_to_settlement_without_claiming_success_of_the_task() {
    assert_eq!(settlement_from_exit(Some(0)), ("succeeded", None));
    assert_eq!(settlement_from_exit(Some(1)).0, "failed");
    assert_eq!(settlement_from_exit(None).0, "failed");
}

#[test]
fn the_screen_tail_stays_bounded() {
    let mut tail = ScreenTail::default();
    for _ in 0..2000 {
        tail.push("0123456789\n");
    }
    assert!(tail.view().len() <= ScreenTail::MAX_BYTES);
}
