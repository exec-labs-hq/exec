//! Antigravity's tool-permission menu, captured from a real swarm run where a terminal worker sat
//! on it for three minutes while Exec still reported the worker as working.

use super::{classify, classify_prompt, Activity, PromptKind};

const ID: &str = "terminal:curated:antigravity";

/// The screen tail exactly as the worker's PTY showed it while blocked.
const PERMISSION_MENU: &str = "\
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
>
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
esc to cancelGemini 3.8 Flash \u{b7} high Calling MCP tool...
\u{25cb} Thought for 9.5s (Analyzing the Setup)
\u{25cf} Called 1 MCP tool (exec/orchestration_status) (ctrl+o to expand)
MCP
\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}\u{2500}
exec/orchestration_status
Allow calling this tool?
> 1. Yes, allow tool call
2. Yes, and always allow tool 'exec/orchestration_status' in this conversation
3. Yes, and always allow tool 'exec/orchestration_status' (Persist to
settings.json)
4. No, deny tool call
5. No, and always deny tool 'exec/orchestration_status' in this conversation
6. No, and always deny tool 'exec/orchestration_status' (Persist to
settings.json)
\u{2191}/\u{2193} Navigate \u{b7} tab Amend
";

#[test]
fn the_permission_menu_is_waiting_input_not_working() {
    assert_eq!(
        classify_prompt(ID, PERMISSION_MENU),
        Some((Activity::WaitingInput, PromptKind::Permission))
    );
}

#[test]
fn the_menu_is_recognised_through_terminal_escape_sequences() {
    let styled = PERMISSION_MENU
        .replace("> 1. Yes", "\u{1b}[36m> 1. Yes")
        .replace("allow tool call", "allow tool call\u{1b}[0m");
    assert_eq!(classify(ID, &styled), Some(Activity::WaitingInput));
}

#[test]
fn an_answered_menu_left_in_the_tail_is_stale() {
    let answered =
        format!("{PERMISSION_MENU}\u{25cf} Called 1 MCP tool\nWorking on the page layout\n");
    assert_eq!(classify(ID, &answered), None);
}

#[test]
fn another_agent_is_not_judged_by_antigravity_grammar() {
    assert_eq!(classify("terminal:curated:droid", PERMISSION_MENU), None);
}

#[test]
fn a_question_without_the_menu_is_not_a_prompt() {
    assert_eq!(classify(ID, "Allow me to explain?\nstill thinking"), None);
}

/// The screen of the Antigravity builder that sat on this menu for ten minutes until the idle
/// watchdog killed it, copied from the result Exec recorded for it, minus the two lines `agy`
/// printed as it exited. The status footer is drawn BELOW the navigation hint here, unlike the
/// capture above, so a rule that wants the hint to be the last line never sees the menu.
const PERMISSION_MENU_WITH_FOOTER_BELOW: &str = "\
⣾  Calling MCP t\n\
⣷  Calling MCP to\n\
⣯  Calling MCP too\n\
em dash character. Return the artifact id/path and a 5-bullet summary.\n\
○ Thought for 7.6s (Clarifying the Task's Scope)\n\
● Explored 7 files (orchestration_status.json, orchestration_report.json, o...)\n\
○ Called 2 MCP tools (exec/orchestration_status, exec/orchestration_report)\n\
○ Calling 1 MCP tool (exec/orchestration_report) (ctrl+o to expand)\n\
MCP\n\
────────────────────────────────────────────────────────────────────────────────\n\
exec/orchestration_status\n\
Allow calling this tool?\n\
> 1. Yes, allow tool call\n\
2. Yes, and always allow tool 'exec/orchestration_status' in this conversation\n\
3. Yes, and always allow tool 'exec/orchestration_status' (Persist to\n\
settings.json)\n\
4. No, deny tool call\n\
5. No, and always deny tool 'exec/orchestration_status' in this conversation\n\
6. No, and always deny tool 'exec/orchestration_status' (Persist to\n\
settings.json)\n\
↑/↓ Navigate · tab Amend\n\
esc to cancelGemini 4 Argon · high
";

#[test]
fn the_menu_is_found_when_the_status_footer_is_drawn_below_the_hint() {
    assert_eq!(
        classify_prompt(ID, PERMISSION_MENU_WITH_FOOTER_BELOW),
        Some((Activity::WaitingInput, PromptKind::Permission))
    );
}

#[test]
fn a_footer_alone_does_not_make_an_answered_menu_current() {
    let answered = format!(
        "{PERMISSION_MENU_WITH_FOOTER_BELOW}\u{25cf} Called 1 MCP tool\nWriting the page\nesc to cancelGemini 4 Argon \u{b7} high\n"
    );
    assert_eq!(classify(ID, &answered), Some(Activity::Working));
}
