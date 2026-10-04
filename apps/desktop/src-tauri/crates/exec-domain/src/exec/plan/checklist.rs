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
    let mut headings = lines
        .iter()
        .enumerate()
        .filter(|(_, line)| **line == CHECKLIST_HEADING)
        .map(|(index, _)| index);
    let Some(heading) = headings.next() else {
        return Ok(None);
    };
    if let Some(second) = headings.next() {
        return Err(PlanError::at(PlanErrorCode::ChecklistDuplicate, second + 1));
    }

    let mut marker_seen = false;
    let mut items: Vec<ChecklistItem> = Vec::new();
    for (index, line) in lines.iter().enumerate().skip(heading + 1) {
        if line.starts_with("## ") {
            break;
        }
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
