use super::types::{Activity, PromptKind};

/// How a process exit settles the attempt. Exit is not success; it is the end of
/// the process. Whether the task actually succeeded is the parent's judgement,
/// made from the result and the worktree, not from the exit code alone.
pub fn settlement_from_exit(code: Option<i32>) -> (&'static str, Option<&'static str>) {
    match code {
        // A clean CLI exit ends the terminal turn, but cannot prove that the
        // delegated task itself succeeded.
        Some(0) => ("stopped", Some("terminal_process_exited")),
        Some(_) => ("failed", Some("nonzero_exit")),
        // No code means the process was signalled (killed / crashed).
        None => ("failed", Some("terminated_by_signal")),
    }
}

/// Remove ANSI escape sequences so the classifier sees plain text.
///
/// This handles the CSI (`ESC [ ... final`) and OSC (`ESC ] ... BEL/ST`) forms
/// that coding TUIs actually emit, plus lone carriage returns. It is not a full
/// terminal emulator; it is only enough for the narrow, positive markers below.
pub fn strip_ansi(input: &str) -> String {
    // Iterate by char, not byte: escape sequences are ASCII, but the surrounding
    // text is UTF-8 and its multi-byte glyphs (the composer markers below) must
    // survive intact.
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(current) = chars.next() {
        match current {
            '\u{1b}' => match chars.peek() {
                Some('[') => {
                    // CSI: consume until a final byte in 0x40..=0x7e.
                    chars.next();
                    while let Some(&next) = chars.peek() {
                        chars.next();
                        if ('\u{40}'..='\u{7e}').contains(&next) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    // OSC: consume until BEL, or ST (ESC backslash).
                    chars.next();
                    while let Some(next) = chars.next() {
                        if next == '\u{07}' {
                            break;
                        }
                        if next == '\u{1b}' {
                            if chars.peek() == Some(&'\\') {
                                chars.next();
                            }
                            break;
                        }
                    }
                }
                _ => {
                    chars.next();
                }
            },
            '\r' => {}
            other => out.push(other),
        }
    }
    out
}

/// The last `n` non-empty, trimmed lines of a stripped screen.
fn tail_lines(screen: &str, n: usize) -> Vec<String> {
    let mut lines: Vec<String> = screen
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    let start = lines.len().saturating_sub(n);
    lines.split_off(start)
}

/// Does the trailing output positively prove a decision prompt is waiting?
///
/// Conservative and shared across agents: these are the common, unambiguous
/// permission phrasings. Anything less certain returns false and the worker
/// stays Working, because a false "needs input" would wake the parent for
/// nothing.
fn looks_like_waiting_input(lines: &[String]) -> bool {
    let Some(last) = lines.last() else {
        return false;
    };
    if is_decision_question(last) && has_answer_grammar(last) {
        return true;
    }
    lines
        .get(lines.len().saturating_sub(2))
        .is_some_and(|line| is_decision_question(line))
        && has_answer_grammar(last)
}

/// Antigravity asks before it calls a tool with a numbered menu, not a `(y/n)` line:
///
/// ```text
/// Allow calling this tool?
/// > 1. Yes, allow tool call
/// 4. No, deny tool call
/// up/down Navigate - tab Amend
/// ```
///
/// The prompt is current only while its navigation hint is the last line of the menu. Antigravity
/// also draws a status footer (`esc to cancel` and the model) that sits above the menu on some
/// redraws and below the hint on others, so footer lines after the hint do not end the prompt.
/// Anything else after the hint is new output, and then the same menu left in the tail proves
/// nothing.
fn antigravity_permission_prompt(lines: &[String]) -> bool {
    let Some(question) = lines
        .iter()
        .rposition(|line| line.starts_with("Allow ") && line.ends_with('?'))
    else {
        return false;
    };
    let mut menu = &lines[question + 1..];
    while let Some((last, rest)) = menu.split_last() {
        if !last.to_ascii_lowercase().contains("esc to cancel") {
            break;
        }
        menu = rest;
    }
    menu.last().is_some_and(|line| line.contains("Navigate"))
        && menu.iter().any(|line| {
            line.trim_start_matches('>')
                .trim_start()
                .starts_with("1. Yes")
        })
        && menu.iter().any(|line| line.contains("No, deny"))
}

fn is_decision_question(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("do you want to proceed")
        || lower.contains("do you want to continue")
        || lower.contains("allow this")
}

fn has_answer_grammar(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("(y/n)")
        || lower.contains("[y/n]")
        || lower.contains("yes/no")
        || lower.ends_with("? (y)")
}

/// How many trailing lines hold a whole Antigravity permission menu with its footer. The menu is
/// ten lines plus the question, and a long tool name wraps its "always allow" rows.
const MENU_TAIL_LINES: usize = 24;

/// Classify one agent's recent output into a positively-proven state, or None.
///
/// None is the honest default: it means "the output does not prove idle or a
/// prompt", so the worker remains Working. Only a recognised, adapter-specific
/// marker downgrades a worker to Idle.
pub fn classify(harness_id: &str, screen: &str) -> Option<Activity> {
    classify_prompt(harness_id, screen).map(|(activity, _)| activity)
}

/// Classify both the observable activity and the prompt kind from recent output.
pub fn classify_prompt(harness_id: &str, screen: &str) -> Option<(Activity, PromptKind)> {
    let plain = strip_ansi(screen);
    let lines = tail_lines(&plain, 12);
    if lines.is_empty() {
        return None;
    }
    let classifier_id = harness_id
        .strip_prefix(crate::terminal_agents::CURATED_TERMINAL_PREFIX)
        .unwrap_or(harness_id);
    if looks_like_waiting_input(&lines)
        || (classifier_id == "antigravity"
            && antigravity_permission_prompt(&tail_lines(&plain, MENU_TAIL_LINES)))
    {
        return Some((Activity::WaitingInput, PromptKind::Permission));
    }
    // While a busy indicator is on screen the agent is working, whatever else
    // the tail contains. This positive "busy" signal prevents a stale idle read.
    let busy = lines.iter().any(|line| {
        let lower = line.to_ascii_lowercase();
        lower.contains("esc to interrupt") || lower.contains("esc to cancel")
    });
    if busy {
        return Some((Activity::Working, PromptKind::Unknown));
    }
    match classifier_id {
        // Codex shows its composer marker with a model-and-workspace footer when
        // it is idle and awaiting the next instruction.
        "codex" => codex_idle_prompt(&lines).then_some((Activity::Idle, PromptKind::Composer)),
        // Claude Code frames its idle prompt box; the boxed prompt line is a
        // stable, positive idle marker.
        "claude_code" => {
            claude_idle_prompt(&lines).then_some((Activity::Idle, PromptKind::Composer))
        }
        // An agent without a tested idle marker never gets a guessed idle state.
        // Its worker settles on process exit instead, which is always correct.
        _ => None,
    }
}

const NO_OUTPUT: &str = "Terminal worker exited without output.";

/// A TUI spinner redraws itself as a line led by a Braille pattern glyph ("\u{289f}  Running c"),
/// and the append-only screen keeps every frame. A frame is not output, and enough of them fill
/// the whole tail window and push the real output out of it. A redraw backspaces over the last
/// frame, so a frame is often led by backspaces, which are control characters, not whitespace.
fn is_spinner_frame(line: &str) -> bool {
    line.trim_start_matches(|c: char| c.is_whitespace() || c.is_control())
        .chars()
        .next()
        .is_some_and(|first| ('\u{2800}'..='\u{28ff}').contains(&first))
}

/// Extract a bounded plain-text summary (`1..=4000` chars) from the terminal screen tail,
/// without spinner frames.
pub fn extract_fallback_summary(screen: &str) -> String {
    let plain = strip_ansi(screen);
    let output: Vec<&str> = plain
        .lines()
        .filter(|line| !is_spinner_frame(line))
        .collect();
    let lines = tail_lines(&output.join("\n"), 24);
    let joined = lines.join("\n");
    let trimmed = joined.trim();
    if trimmed.is_empty() {
        return NO_OUTPUT.to_string();
    }
    let count = trimmed.chars().count();
    if count <= 4_000 {
        return trimmed.to_string();
    }
    trimmed.chars().skip(count - 4_000).collect()
}

/// A TUI redraws by moving the cursor, and flattening that to text leaves stray pieces of lines
/// ("ool...", "\u{25cf}", "Ca"). A line with no word of four letters is such a piece, not output.
/// This is a heuristic for a diagnostic only: without a terminal emulator the screen cannot be
/// reconstructed exactly.
fn is_redraw_fragment(line: &str) -> bool {
    !line
        .split(|c: char| !c.is_alphabetic())
        .any(|word| word.chars().count() >= 4)
}

/// What the lead is told when a terminal worker's process ends without a report: how it ended
/// first, since the screen alone rarely says, then what it last printed. A clean exit is only the
/// screen, unfiltered, because a short line may be the whole answer. After a failure the reason
/// already says what happened, so stray redraw fragments are dropped from what follows.
pub fn exit_summary(exit_code: Option<i32>, screen: &str) -> String {
    let screen = extract_fallback_summary(screen);
    let reason = match exit_code {
        Some(0) => return screen,
        Some(code) => format!("The agent exited with code {code} before it reported."),
        None => "The agent was stopped before it reported.".to_string(),
    };
    let kept: Vec<&str> = screen
        .lines()
        .filter(|line| !is_redraw_fragment(line))
        .collect();
    if screen == NO_OUTPUT || kept.is_empty() {
        reason
    } else {
        format!("{reason}\n\n{}", kept.join("\n"))
    }
}

fn codex_idle_prompt(lines: &[String]) -> bool {
    let Some((composer, footer)) = lines.get(lines.len().saturating_sub(2)).zip(lines.last())
    else {
        return false;
    };
    // `\u{203a}` followed immediately by the model/workspace footer is Codex's
    // empty composer. Older lines cannot remain authoritative after new output.
    composer == "\u{203a}" && footer.contains(" · ")
}

fn claude_idle_prompt(lines: &[String]) -> bool {
    // Claude's empty boxed composer must be the current final line, not an
    // earlier prompt box left in the append-only screen tail.
    lines.last().is_some_and(|line| line == "\u{2502} >")
}
