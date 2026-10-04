//! Strict parsing of one review report. Every rule is a plain string check.

use super::{
    Finding, Location, ReviewError, ReviewErrorCode, ReviewReport, Severity, FINDINGS_HEADING,
    FINDINGS_MARKER, MAX_FINDINGS, MAX_FINDING_TITLE_CHARS, MAX_LOCATION_CHARS, MAX_REVIEWER_CHARS,
    MAX_REVIEW_SUMMARY_CHARS, NO_PLAN, REVIEW_SCHEMA,
};
use crate::exec::plan::{field_value, parse_folder_name, split_lines, valid_updated, within};

const FIELD_KEYS: [&str; 6] = ["exec", "id", "plan", "reviewer", "reviewed", "summary"];
const HEADER_LINES: usize = 8;
const ID_SUFFIX_CHARS: std::ops::RangeInclusive<usize> = 4..=12;

/// The report id of an allowed file name, `<id>.md`, or `None`.
pub fn parse_report_name(name: &str) -> Option<&str> {
    let id = name.strip_suffix(".md")?;
    valid_id(id).then_some(id)
}

/// `dddddddd-dddddd-[a-z0-9]{4,12}`: sortable by time, unique by suffix.
fn valid_id(id: &str) -> bool {
    let mut parts = id.splitn(3, '-');
    let (Some(date), Some(time), Some(suffix)) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    let digits = |value: &str, count: usize| {
        value.len() == count && value.bytes().all(|byte| byte.is_ascii_digit())
    };
    digits(date, 8)
        && digits(time, 6)
        && ID_SUFFIX_CHARS.contains(&suffix.len())
        && suffix
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

/// Parse and validate a whole report against the id of its file name.
pub fn parse_report(file_id: &str, text: &str) -> Result<ReviewReport, ReviewError> {
    let lines = split_lines(text);
    let fields = read_header(&lines, file_id)?;
    if lines.get(HEADER_LINES).copied() != Some("") {
        return Err(ReviewError::at(
            ReviewErrorCode::MissingBlankLine,
            HEADER_LINES + 1,
        ));
    }
    let findings = parse_findings(&lines)?;
    let [_, id, plan, reviewer, reviewed, summary] = fields;
    Ok(ReviewReport {
        id: id.to_string(),
        plan: (plan != NO_PLAN).then(|| plan.to_string()),
        reviewer: reviewer.to_string(),
        reviewed: reviewed.to_string(),
        summary: summary.to_string(),
        findings,
    })
}

fn read_header<'a>(lines: &[&'a str], file_id: &str) -> Result<[&'a str; 6], ReviewError> {
    if lines.len() < HEADER_LINES || lines[0] != "---" || lines[HEADER_LINES - 1] != "---" {
        return Err(ReviewError::at(ReviewErrorCode::HeaderDelimiter, 1));
    }
    let mut values = [""; 6];
    for (index, key) in FIELD_KEYS.iter().enumerate() {
        let line = index + 2;
        let value = field_value(lines[index + 1], key)
            .ok_or(ReviewError::at(ReviewErrorCode::FieldOrder, line))?;
        if let Some(code) = value_error(key, value, file_id) {
            return Err(ReviewError::at(code, line));
        }
        values[index] = value;
    }
    Ok(values)
}

fn value_error(key: &str, value: &str, file_id: &str) -> Option<ReviewErrorCode> {
    match key {
        "exec" if value != REVIEW_SCHEMA => Some(ReviewErrorCode::BadSchema),
        "id" if !valid_id(value) => Some(ReviewErrorCode::BadId),
        "id" if value != file_id => Some(ReviewErrorCode::IdMismatch),
        "plan" if value != NO_PLAN && parse_folder_name(value).is_err() => {
            Some(ReviewErrorCode::BadPlan)
        }
        "reviewer" if !within(value, MAX_REVIEWER_CHARS) => Some(ReviewErrorCode::BadReviewer),
        "reviewed" if !valid_updated(value) => Some(ReviewErrorCode::BadReviewed),
        "summary" if !within(value, MAX_REVIEW_SUMMARY_CHARS) => Some(ReviewErrorCode::BadSummary),
        _ => None,
    }
}

/// The one `## Findings` section: the marker, then findings with their
/// indented detail lines, or `None.` when there are none.
fn parse_findings(lines: &[&str]) -> Result<Vec<Finding>, ReviewError> {
    let mut headings = lines
        .iter()
        .enumerate()
        .skip(HEADER_LINES)
        .filter(|(_, line)| **line == FINDINGS_HEADING)
        .map(|(index, _)| index);
    let Some(heading) = headings.next() else {
        return Err(ReviewError::new(ReviewErrorCode::FindingsMissing));
    };
    if let Some(second) = headings.next() {
        return Err(ReviewError::at(
            ReviewErrorCode::FindingsDuplicate,
            second + 1,
        ));
    }
    let mut marker_seen = false;
    let mut none_seen = false;
    let mut findings: Vec<Finding> = Vec::new();
    for (index, line) in lines.iter().enumerate().skip(heading + 1) {
        let line_number = index + 1;
        if line.starts_with("## ") {
            break;
        }
        if line.trim_matches(|c| c == ' ' || c == '\t').is_empty() {
            continue;
        }
        if !marker_seen {
            if *line != FINDINGS_MARKER {
                return Err(ReviewError::at(
                    ReviewErrorCode::FindingsMarker,
                    line_number,
                ));
            }
            marker_seen = true;
            continue;
        }
        if *line == "None." && findings.is_empty() && !none_seen {
            none_seen = true;
            continue;
        }
        if none_seen {
            return Err(ReviewError::at(ReviewErrorCode::FindingItem, line_number));
        }
        if let Some(detail) = line.strip_prefix("  ") {
            let finding = findings
                .last_mut()
                .ok_or(ReviewError::at(ReviewErrorCode::FindingDetail, line_number))?;
            apply_detail(finding, detail, line_number)?;
            continue;
        }
        let finding = parse_finding(line)
            .ok_or(ReviewError::at(ReviewErrorCode::FindingItem, line_number))?;
        if findings
            .last()
            .is_some_and(|last| finding.number <= last.number)
        {
            return Err(ReviewError::at(ReviewErrorCode::FindingIds, line_number));
        }
        findings.push(finding);
        if findings.len() > MAX_FINDINGS {
            return Err(ReviewError::at(ReviewErrorCode::FindingCount, line_number));
        }
    }
    if !marker_seen {
        return Err(ReviewError::at(
            ReviewErrorCode::FindingsMarker,
            heading + 1,
        ));
    }
    Ok(findings)
}

/// `- [ ] R<1-99> <high|medium|low> <title>` or `- [x] ...`, not indented.
fn parse_finding(line: &str) -> Option<Finding> {
    let rest = line.strip_prefix("- [")?;
    let (resolved, rest) = if let Some(rest) = rest.strip_prefix(" ] ") {
        (false, rest)
    } else {
        (true, rest.strip_prefix("x] ")?)
    };
    let rest = rest.strip_prefix('R')?;
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if !(1..=2).contains(&digits) || rest.starts_with('0') {
        return None;
    }
    let (number, rest) = rest.split_at(digits);
    let (severity, title) = rest.strip_prefix(' ')?.split_once(' ')?;
    if !within(title, MAX_FINDING_TITLE_CHARS) || title.starts_with([' ', '\t']) {
        return None;
    }
    Some(Finding {
        number: number.parse().ok()?,
        severity: Severity::parse(severity)?,
        title: title.to_string(),
        resolved,
        location: None,
    })
}

/// A `- Key: value` line under a finding. Only `Location` is read; the other
/// keys (evidence, action, resolution, previously) are prose for people and
/// agents. A second `Location` is an error rather than a silent choice, and so
/// is an indented checkbox: read as prose, that finding would vanish from the
/// count.
fn apply_detail(finding: &mut Finding, detail: &str, line: usize) -> Result<(), ReviewError> {
    if detail.trim_start_matches([' ', '\t']).starts_with("- [") {
        return Err(ReviewError::at(ReviewErrorCode::FindingDetail, line));
    }
    let Some(value) = detail.strip_prefix("- Location:") else {
        return Ok(());
    };
    let location = parse_location(value.trim_matches(|c| c == ' ' || c == '\t'))
        .ok_or(ReviewError::at(ReviewErrorCode::BadLocation, line))?;
    if finding.location.replace(location).is_some() {
        return Err(ReviewError::at(ReviewErrorCode::BadLocation, line));
    }
    Ok(())
}

/// `path`, `path:42`, or `path:42-50` (the range end is not kept). The path is
/// relative, has no `.` or `..` part, and no backslash or control character.
fn parse_location(value: &str) -> Option<Location> {
    if value.is_empty() || value.chars().count() > MAX_LOCATION_CHARS {
        return None;
    }
    let (path, line) = match value.rsplit_once(':') {
        Some((path, lines)) => (path, Some(parse_line(lines)?)),
        None => (value, None),
    };
    let safe_part = |part: &str| !part.is_empty() && part != "." && part != "..";
    let safe = !path.starts_with('/')
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
        && path.split('/').all(safe_part);
    safe.then(|| Location {
        path: path.to_string(),
        line,
    })
}

/// `42` or `42-50`, both positive.
fn parse_line(value: &str) -> Option<u32> {
    let (start, end) = value.split_once('-').unwrap_or((value, value));
    let number = |text: &str| -> Option<u32> {
        let valid = !text.is_empty()
            && !text.starts_with('0')
            && text.bytes().all(|byte| byte.is_ascii_digit());
        valid.then(|| text.parse().ok()).flatten()
    };
    let (start, end) = (number(start)?, number(end)?);
    (end >= start).then_some(start)
}
