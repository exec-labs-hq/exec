use std::path::Path;

use sha2::{Digest, Sha256};

use super::paths::{descend, refuse, split_components};
use super::MAX_REPORT_BYTES;

/// The durable details recorded for one Goal Run report.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReportRecord {
    pub relative_path: String,
    pub byte_length: i64,
    pub sha256: String,
    /// Set after the report is committed to the Run branch.
    pub commit_sha: Option<String>,
}

/// The facts rendered into one Goal Run report.
pub struct ReportSubject<'a> {
    pub goal_slug: &'a str,
    pub run_id: &'a str,
    pub goal_title: &'a str,
    pub objective: &'a str,
    pub trigger: &'a str,
    pub started_at_ms: i64,
    pub max_run_seconds: i64,
}

/// The immutable terminal facts for a Run report written after settlement.
pub struct TerminalReportSubject<'a> {
    pub goal_slug: &'a str,
    pub run_id: &'a str,
    pub goal_title: &'a str,
    pub objective: &'a str,
    pub trigger: &'a str,
    pub outcome: &'a str,
    pub started_at_ms: i64,
    pub ended_at_ms: i64,
    pub max_run_seconds: i64,
}

/// Render the report from the Run facts fixed before filesystem work begins.
pub fn render(subject: &ReportSubject<'_>) -> String {
    let started = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(subject.started_at_ms)
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_else(|| "unknown".to_string());
    format!(
        "<!-- exec-goal-run:v1 run_id=\"{run}\" goal_slug=\"{goal}\" -->\n\
         # {title}\n\n\
         Status: Workspace ready\n\
         Trigger: {trigger}\n\
         Started: {started}\n\
         Time limit: {limit}\n\n\
         ## Objective\n\n\
         {objective}\n\n\
         ## Outcome\n\n\
         An isolated workspace was prepared for this Run.\n\
         No coding agent has run and no code has been changed, reviewed, or published.\n",
        run = escape_inline(subject.run_id),
        goal = escape_inline(subject.goal_slug),
        title = escape_inline(subject.goal_title),
        trigger = escape_inline(subject.trigger),
        started = started,
        limit = format_duration(subject.max_run_seconds),
        objective = escape_block(subject.objective),
    )
}

/// Render a terminal report from the durable facts fixed by Run settlement.
///
/// This deliberately reports only lifecycle facts. A parent agent may delegate
/// arbitrary work, so the host cannot truthfully infer a coding result from a
/// settled Run alone.
pub fn render_terminal(subject: &TerminalReportSubject<'_>) -> String {
    let started = timestamp(subject.started_at_ms);
    let ended = timestamp(subject.ended_at_ms);
    format!(
        "<!-- exec-goal-run:v1 run_id=\"{run}\"{goal} -->\n\
         # {title}\n\n\
         Status: {outcome}\n\
         Trigger: {trigger}\n\
         Started: {started}\n\
         Finished: {ended}\n\
         Time limit: {limit}\n\n\
         ## Objective\n\n\
         {objective}\n\n\
         ## Outcome\n\n\
         This Run settled with the durable outcome shown above.\n\
         The report does not infer coding, review, or publication from lifecycle state alone.\n",
        run = escape_inline(subject.run_id),
        goal = goal_attribute(subject.goal_slug),
        title = escape_inline(subject.goal_title),
        outcome = escape_inline(subject.outcome),
        trigger = escape_inline(subject.trigger),
        started = started,
        ended = ended,
        limit = format_duration(subject.max_run_seconds),
        objective = escape_block(subject.objective),
    )
}

/// Create one report, or accept the report already present only when its bytes
/// are identical. A retry can therefore recover, but cannot replace a report
/// authored by another Run attempt.
pub fn write(root: &Path, relative: &str, contents: &str) -> Result<ReportRecord, std::io::Error> {
    if contents.len() > MAX_REPORT_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "report exceeds its bound",
        ));
    }
    let components =
        split_components(relative).ok_or_else(|| refuse("report path escapes the repository"))?;
    let (name, parents) = components
        .split_last()
        .ok_or_else(|| refuse("report path escapes the repository"))?;
    let directory = descend(root, parents, true)?;
    directory.write_create_or_identical(name, contents.as_bytes())?;
    Ok(ReportRecord {
        relative_path: relative.to_string(),
        byte_length: contents.len() as i64,
        sha256: digest(contents.as_bytes()),
        commit_sha: None,
    })
}

fn digest(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// The `goal_slug` marker attribute, absent for a standalone Run.
fn goal_attribute(slug: &str) -> String {
    if slug.is_empty() {
        String::new()
    } else {
        format!(" goal_slug=\"{}\"", escape_inline(slug))
    }
}

fn timestamp(value: i64) -> String {
    chrono::DateTime::<chrono::Utc>::from_timestamp_millis(value)
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_else(|| "unknown".to_string())
}

fn escape_inline(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_control())
        .flat_map(|character| match character {
            '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>' | '#' | '|' => {
                vec!['\\', character]
            }
            other => vec![other],
        })
        .collect()
}

fn escape_block(value: &str) -> String {
    let quoted: Vec<String> = value
        .lines()
        .map(|line| {
            let cleaned: String = line
                .chars()
                .filter(|character| !character.is_control())
                .collect();
            let neutral = cleaned.replace("<!--", "<\\!--").replace("-->", "--\\>");
            format!("> {neutral}")
        })
        .collect();
    if quoted.is_empty() {
        "> (no objective)".to_string()
    } else {
        quoted.join("\n")
    }
}

fn format_duration(seconds: i64) -> String {
    match seconds {
        value if value % 3600 == 0 && value >= 3600 => {
            let hours = value / 3600;
            if hours == 1 {
                "1 hour".to_string()
            } else {
                format!("{hours} hours")
            }
        }
        value if value % 60 == 0 => format!("{} minutes", value / 60),
        value => format!("{value} seconds"),
    }
}
