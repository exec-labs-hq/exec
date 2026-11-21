//! The agent-managed checklist section.

use super::{
    split_lines, PlanError, PlanErrorCode, CHECKLIST_HEADING, CHECKLIST_MARKER,
    MAX_CHECKLIST_ITEMS, MAX_ITEM_TEXT_CHARS,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChecklistItem {
    /// The number in `C<number>`, 1 to 99.
    pub number: u8,
    pub text: String,
    pub done: bool,
}

impl ChecklistItem {
    /// `C1`, `C12`, as written in the file.
    pub fn id(&self) -> String {
        format!("C{}", self.number)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Checklist {
    pub items: Vec<ChecklistItem>,
}

impl Checklist {
    pub fn done_count(&self) -> usize {
        self.items.iter().filter(|item| item.done).count()
    }

    pub fn total(&self) -> usize {
        self.items.len()
    }
}

/// Parse the `## Checklist` section of a whole file.
///
/// `Ok(None)` means there is no section. A malformed section is an error, so
/// a half-edited checklist never silently reads as empty.
pub fn parse_checklist(text: &str) -> Result<Option<Checklist>, PlanError> {
    let lines = split_lines(text);
    let Some((heading, end)) = checklist_bounds(&lines)? else {
        return Ok(None);
    };

    let mut marker_seen = false;
    let mut items: Vec<ChecklistItem> = Vec::new();
    for (index, line) in lines.iter().enumerate().take(end).skip(heading + 1) {
        if line.trim_matches(|c| c == ' ' || c == '\t').is_empty() {
            continue;
        }
        let line_number = index + 1;
        if !marker_seen {
            if *line != CHECKLIST_MARKER {
                return Err(PlanError::at(PlanErrorCode::ChecklistMarker, line_number));
            }
            marker_seen = true;
            continue;
        }
        let item =
            parse_item(line).ok_or(PlanError::at(PlanErrorCode::ChecklistItem, line_number))?;
        if items.last().is_some_and(|last| item.number <= last.number) {
            return Err(PlanError::at(PlanErrorCode::ChecklistIds, line_number));
        }
        items.push(item);
        if items.len() > MAX_CHECKLIST_ITEMS {
            return Err(PlanError::at(PlanErrorCode::ChecklistCount, line_number));
        }
    }
    if !marker_seen {
        return Err(PlanError::at(PlanErrorCode::ChecklistMarker, heading + 1));
    }
    if items.is_empty() {
        return Err(PlanError::at(PlanErrorCode::ChecklistCount, heading + 1));
    }
    Ok(Some(Checklist { items }))
}

fn checklist_bounds(lines: &[&str]) -> Result<Option<(usize, usize)>, PlanError> {
    let mut fence: Option<(u8, usize)> = None;
    let mut heading: Option<usize> = None;
    let mut end: Option<usize> = None;
    for (index, line) in lines.iter().enumerate() {
        if update_fence(line, &mut fence) {
            continue;
        }
        if *line == CHECKLIST_HEADING {
            if heading.is_some() {
                return Err(PlanError::at(PlanErrorCode::ChecklistDuplicate, index + 1));
            }
            heading = Some(index);
        } else if heading.is_some() && end.is_none() && line.starts_with("## ") {
            end = Some(index);
        }
    }
    Ok(heading.map(|start| (start, end.unwrap_or(lines.len()))))
}

fn update_fence(line: &str, fence: &mut Option<(u8, usize)>) -> bool {
    let spaces = line.bytes().take_while(|&b| b == b' ').count();
    if spaces > 3 {
        return fence.is_some();
    }
    let rest = &line[spaces..];
    match *fence {
        None => {
            let Some(&ch @ (b'`' | b'~')) = rest.as_bytes().first() else {
                return false;
            };
            let count = rest.bytes().take_while(|&b| b == ch).count();
            if count >= 3 && (ch == b'~' || !rest[count..].contains('`')) {
                *fence = Some((ch, count));
                return true;
            }
            false
        }
        Some((ch, open_len)) => {
            let count = rest.bytes().take_while(|&b| b == ch).count();
            if count >= open_len && rest[count..].bytes().all(|b| b == b' ' || b == b'\t') {
                *fence = None;
            }
            true
        }
    }
}

/// `- [ ] C<1-99> <1-100 chars>` or `- [x] ...`, with no indentation.
fn parse_item(line: &str) -> Option<ChecklistItem> {
    let rest = line.strip_prefix("- [")?;
    let (done, rest) = if let Some(rest) = rest.strip_prefix(" ] ") {
        (false, rest)
    } else {
        (true, rest.strip_prefix("x] ")?)
    };
    let rest = rest.strip_prefix('C')?;
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if !(1..=2).contains(&digits) || rest.starts_with('0') {
        return None;
    }
    let (number, rest) = rest.split_at(digits);
    let text = rest.strip_prefix(' ')?;
    if !(1..=MAX_ITEM_TEXT_CHARS).contains(&text.chars().count()) {
        return None;
    }
    Some(ChecklistItem {
        number: number.parse().ok()?,
        text: text.to_string(),
        done,
    })
}

#[cfg(test)]
mod tests {
    use crate::exec::plan::PlanDocument;

    const DECISION_FENCED: &str = include_str!("fixtures/valid/fenced-checklist-decision--plan.md");
    const TILDE_FENCED: &str = include_str!("fixtures/valid/fenced-checklist-tilde--plan.md");

    #[test]
    fn backtick_fenced_checklist_in_decision_plan_parses_as_none() {
        let doc = PlanDocument::parse("EXE-42-fixture", "plan.md", DECISION_FENCED).unwrap();
        assert_eq!(doc.checklist, None);
    }

    #[test]
    fn tilde_fenced_checklist_before_real_checklist_parses_real_section_only() {
        let doc = PlanDocument::parse("EXE-42-fixture", "plan.md", TILDE_FENCED).unwrap();
        let checklist = doc.checklist.unwrap();
        assert_eq!(checklist.items.len(), 1);
        assert_eq!(checklist.items[0].id(), "C1");
        assert_eq!(checklist.items[0].text, "Real step");
    }

    #[test]
    fn crlf_fenced_example_and_fenced_headings_are_ignored() {
        let crlf = concat!(
            "---\r\n",
            "exec: plan/v1\r\n",
            "id: EXE-42\r\n",
            "kind: feature\r\n",
            "status: building\r\n",
            "title: CRLF fence handling\r\n",
            "summary: Fenced headings with CRLF endings stay inert\r\n",
            "updated: 2026-10-02T14:02:00Z\r\n",
            "---\r\n",
            "\r\n",
            "> Approved by human.\r\n",
            "\r\n",
            "   ```md\r\n",
            "## Checklist\r\n",
            "\r\n",
            "<!-- exec-checklist:v1 agent-managed -->\r\n",
            "- [ ] C1 Example only\r\n",
            " ```\r\n",
            "\r\n",
            "## Checklist\r\n",
            "\r\n",
            "<!-- exec-checklist:v1 agent-managed -->\r\n",
            "- [x] C1 First real step\r\n",
            "- [ ] C2 Second real step\r\n",
            "\r\n",
            "## Notes\r\n",
            "\r\n",
            "~~~~\r\n",
            "## Checklist\r\n",
            "~~~~\r\n",
        );
        let doc = PlanDocument::parse("EXE-42-fixture", "plan.md", crlf).unwrap();
        let checklist = doc.checklist.unwrap();
        assert_eq!((checklist.done_count(), checklist.total()), (1, 2));
        assert_eq!(checklist.items[0].text, "First real step");
        assert_eq!(checklist.items[1].text, "Second real step");
    }
}
