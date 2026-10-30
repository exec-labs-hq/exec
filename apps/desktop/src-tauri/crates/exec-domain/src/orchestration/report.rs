//! Reports: the whole of a result that is longer than the places that show it can carry.
//!
//! A message holds `MESSAGE_MAX_CHARS` and a dependent reads `RESULT_EXCERPT_CHARS` of a
//! dependency, so a result longer than the second is kept whole as a report. The message that
//! announces it carries the first part and the report's id, so nothing is lost and nothing is
//! clipped without saying where the rest is. No I/O: storage is in `store::orchestration::reports`.

use super::delegation_policy::MESSAGE_MAX_CHARS;
pub use super::dispatcher::RESULT_EXCERPT_CHARS as INLINE_CHARS;

/// The longest result an agent may send. It bounds one row, and the model's own patience.
pub const REPORT_MAX_CHARS: usize = 60_000;
/// What one Run may keep in reports, so a runaway swarm cannot fill the disk.
pub const RUN_REPORT_BYTES_MAX: i64 = 8 * 1024 * 1024;
/// How much of a report one read returns, so reading never floods the reader's context.
pub const READ_PAGE_CHARS: usize = 12_000;

/// Where the whole of a result is kept, as a message or a dependent's brief names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReportRef {
    pub id: String,
    /// The length of the whole report.
    pub chars: usize,
}

/// A new report's id. Unguessable, so holding it is the right to name it within its Run.
pub fn new_id() -> String {
    format!("rpt_{}", uuid::Uuid::new_v4().simple())
}

/// Whether a result of `chars` characters is kept as a report.
pub const fn is_kept_whole(chars: usize) -> bool {
    chars > INLINE_CHARS
}

/// A result kept whole: the report's id, and what the message announcing it carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept {
    pub id: String,
    pub carried: String,
}

/// How a result of this `text` is kept, or `None` when the message carries it all and nothing
/// more is needed.
pub fn keep(text: &str) -> Option<Kept> {
    is_kept_whole(text.chars().count()).then(|| {
        let id = new_id();
        let carried = message_text(text, &id);
        Kept { id, carried }
    })
}

/// What the message carries for a result kept as report `id`: the whole text while it fits, and
/// otherwise its first part followed by where the rest is.
pub fn message_text(full: &str, id: &str) -> String {
    let chars = full.chars().count();
    if chars <= MESSAGE_MAX_CHARS {
        return full.to_string();
    }
    let footer = format!(
        "\n\n[Report of {chars} characters. This is the first part. Read the rest with orchestration_report, id {id}.]"
    );
    let room = MESSAGE_MAX_CHARS - footer.chars().count();
    let head: String = full.chars().take(room).collect();
    // Prefer ending on a whole line, unless that would give up more than a fifth of the room.
    let end = head
        .rfind('\n')
        .filter(|at| head[..*at].chars().count() >= room * 4 / 5)
        .unwrap_or(head.len());
    format!("{}{footer}", head[..end].trim_end())
}

/// `text` cut to what a report can hold, with a closing note when it was cut. For a result Exec
/// writes on an agent's behalf, which must be recorded however long the agent was.
pub fn capped(text: &str) -> String {
    if text.chars().count() <= REPORT_MAX_CHARS {
        return text.to_string();
    }
    let note = format!("\n[Cut at {REPORT_MAX_CHARS} characters.]");
    let room = REPORT_MAX_CHARS - note.chars().count();
    format!("{}{note}", text.chars().take(room).collect::<String>())
}

/// The part of `text` a reader asked for, and where the next part starts, if there is one.
pub fn page_bounds(chars: usize, offset: usize) -> (usize, Option<usize>) {
    let end = (offset + READ_PAGE_CHARS).min(chars);
    (end - offset.min(end), (end < chars).then_some(end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_result_is_kept_whole_only_past_what_a_dependent_reads() {
        assert!(!is_kept_whole(INLINE_CHARS));
        assert!(is_kept_whole(INLINE_CHARS + 1));
    }

    #[test]
    fn a_result_that_fits_a_message_is_carried_unchanged() {
        let text = "x".repeat(MESSAGE_MAX_CHARS);
        assert_eq!(message_text(&text, "rpt_1"), text);
    }

    #[test]
    fn a_longer_result_is_carried_as_its_first_part_and_the_report_it_lives_in() {
        let text = format!("{}\n", "word ".repeat(3_000)).repeat(4);
        let carried = message_text(&text, "rpt_0123456789abcdef");
        assert!(carried.chars().count() <= MESSAGE_MAX_CHARS);
        assert!(carried.starts_with("word word"));
        assert!(carried.contains("rpt_0123456789abcdef"));
        assert!(carried.contains(&format!("{} characters", text.chars().count())));
        assert!(carried.contains("orchestration_report"));
    }

    #[test]
    fn the_first_part_ends_on_a_whole_line_when_one_is_near_enough() {
        let line = format!("{}\n", "a".repeat(99));
        let carried = message_text(&line.repeat(100), "rpt_1");
        let body = carried.split("\n\n[Report").next().unwrap();
        assert!(
            body.lines().all(|l| l.len() == 99),
            "no half line: {body:?}"
        );
    }

    #[test]
    fn cutting_never_splits_a_multibyte_character() {
        let carried = message_text(&"é".repeat(9_000), "rpt_1");
        assert!(carried.chars().count() <= MESSAGE_MAX_CHARS);
        assert!(carried.starts_with("éé"));
    }

    #[test]
    fn a_read_returns_one_page_and_says_where_the_next_starts() {
        assert_eq!(page_bounds(100, 0), (100, None));
        assert_eq!(
            page_bounds(READ_PAGE_CHARS * 2 + 5, 0),
            (READ_PAGE_CHARS, Some(READ_PAGE_CHARS))
        );
        assert_eq!(
            page_bounds(READ_PAGE_CHARS * 2 + 5, READ_PAGE_CHARS * 2),
            (5, None)
        );
        assert_eq!(
            page_bounds(10, 99),
            (0, None),
            "past the end is an empty last page"
        );
    }

    #[test]
    fn text_past_the_report_limit_is_cut_and_says_so_while_shorter_text_is_untouched() {
        assert_eq!(capped("short"), "short");
        let cut = capped(&"x".repeat(REPORT_MAX_CHARS + 5_000));
        assert_eq!(cut.chars().count(), REPORT_MAX_CHARS);
        assert!(cut.ends_with("[Cut at 60000 characters.]"));
        let exact = "y".repeat(REPORT_MAX_CHARS);
        assert_eq!(capped(&exact), exact);
    }

    #[test]
    fn ids_are_unique_and_fit_the_column() {
        let (a, b) = (new_id(), new_id());
        assert_ne!(a, b);
        assert!((8..=64).contains(&a.len()));
    }
}
