//! The first message of a Run, built once when the Run is admitted.
//!
//! Pure text: nothing here reads the Loop again later, so editing a Loop never
//! changes the instruction a Run already carries.

/// The guide every Loop agent is told to use.
pub const GUIDE_SKILL: &str = "exec-loops-guide";

const STARTING_STEPS: &str =
    "Use the exec-loops-guide skill. Call loop_status first, then loop_history, \
read the plan if there is one, and do the next unchecked item. When you stop, call loop_report.";

const CONTINUING_STEPS: &str =
    "Use the exec-loops-guide skill. Call loop_status first, read the plan, \
do the next unchecked item, and call loop_report when you stop.";

/// What a Run is told besides the goal.
#[derive(Debug, Default, Clone)]
pub struct BriefContext<'a> {
    /// The previous Run's own summary, when this Run continues or resumes one.
    pub previous_summary: Option<&'a str>,
    /// What the person typed when they resumed a paused pursuit.
    pub person_message: Option<&'a str>,
    /// A later Run of the same pursuit, which works in the same work tree.
    pub continuing: bool,
}

pub fn build_brief(goal: &str, context: &BriefContext<'_>) -> String {
    let mut brief = format!("Your goal:\n{}\n", goal.trim());
    if let Some(summary) = context
        .previous_summary
        .filter(|text| !text.trim().is_empty())
    {
        brief.push_str(&format!(
            "\nWhat the previous Run said:\n{}\n",
            summary.trim()
        ));
    }
    if let Some(message) = context
        .person_message
        .filter(|text| !text.trim().is_empty())
    {
        brief.push_str(&format!("\nThe person says: {}\n", message.trim()));
    }
    brief.push('\n');
    brief.push_str(if context.continuing {
        CONTINUING_STEPS
    } else {
        STARTING_STEPS
    });
    brief
}

/// The message that asks an agent which ended its turn without a report to
/// report. Fixed text, so a test can pin it.
pub const REMINDER: &str = "Your turn ended without a report. Call the `loop_report` tool now: \
`achieved` if the goal is met and verified, `continue` with what the next Run should do first, or \
`blocked` with your question.";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_first_run_gets_what_to_achieve_and_the_steps() {
        let brief = build_brief("  Keep CI green.  ", &BriefContext::default());
        assert!(brief.starts_with("Your goal:\nKeep CI green.\n"));
        assert!(brief.contains("loop_status first, then loop_history"));
        assert!(!brief.contains("previous Run"));
    }

    #[test]
    fn a_resumed_run_carries_the_summary_and_the_persons_words() {
        let brief = build_brief(
            "Keep CI green.",
            &BriefContext {
                previous_summary: Some("Waiting on which registry to use."),
                person_message: Some("Use the internal one."),
                continuing: true,
            },
        );
        assert!(brief.contains("What the previous Run said:\nWaiting on which registry to use."));
        assert!(brief.contains("The person says: Use the internal one."));
        assert!(brief.contains("do the next unchecked item"));
        assert!(!brief.contains("then loop_history"));
    }

    #[test]
    fn empty_context_adds_nothing() {
        let brief = build_brief(
            "G",
            &BriefContext {
                previous_summary: Some("  "),
                person_message: Some(""),
                continuing: false,
            },
        );
        assert!(!brief.contains("previous Run") && !brief.contains("The person says"));
    }

    #[test]
    fn the_reminder_names_all_three_verdicts() {
        for word in ["achieved", "continue", "blocked", "loop_report"] {
            assert!(REMINDER.contains(word));
        }
        assert!(!REMINDER.contains('\u{2014}'));
    }
}
