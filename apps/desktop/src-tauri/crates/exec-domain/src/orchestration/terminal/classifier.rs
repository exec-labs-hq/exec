use super::types::Activity;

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

/// Classify one agent's recent output into a positively-proven state, or None.
///
/// None is the honest default: it means "the output does not prove idle or a
/// prompt", so the worker remains Working. Only a recognised, adapter-specific
/// marker downgrades a worker to Idle.
pub fn classify(harness_id: &str, screen: &str) -> Option<Activity> {
    let plain = strip_ansi(screen);
    let lines = tail_lines(&plain, 12);
    if lines.is_empty() {
        return None;
    }
    if looks_like_waiting_input(&lines) {
        return Some(Activity::WaitingInput);
    }
    // While a busy indicator is on screen the agent is working, whatever else
    // the tail contains. This positive "busy" signal prevents a stale idle read.
    let busy = lines.iter().any(|line| {
        let lower = line.to_ascii_lowercase();
        lower.contains("esc to interrupt") || lower.contains("esc to cancel")
    });
    if busy {
        return Some(Activity::Working);
    }
    let classifier_id = harness_id
        .strip_prefix(crate::terminal_agents::CURATED_TERMINAL_PREFIX)
        .unwrap_or(harness_id);
    match classifier_id {
        // Codex shows its composer marker with a model-and-workspace footer when
        // it is idle and awaiting the next instruction.
        "codex" => codex_idle_prompt(&lines).then_some(Activity::Idle),
        // Claude Code frames its idle prompt box; the boxed prompt line is a
        // stable, positive idle marker.
        "claude_code" => claude_idle_prompt(&lines).then_some(Activity::Idle),
        // An agent without a tested idle marker never gets a guessed idle state.
        // Its worker settles on process exit instead, which is always correct.
        _ => None,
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
