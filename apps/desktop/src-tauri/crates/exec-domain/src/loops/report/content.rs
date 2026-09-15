use std::path::Path;

use sha2::{Digest, Sha256};

use crate::store::loops::ReportRecord;

use super::paths::{descend, refuse, split_components};
use super::MAX_REPORT_BYTES;

/// What the report says about a Run.
pub struct ReportSubject<'a> {
    pub loop_id: &'a str,
    pub run_id: &'a str,
    pub loop_name: &'a str,
    pub objective: &'a str,
    pub trigger: &'a str,
    pub started_at_ms: i64,
    pub max_run_seconds: i64,
}

/// Render the report.
///
/// Every value that came from a person is fenced or escaped, because this file is
/// rendered as Markdown in the app, committed to a repository, and read by later
/// Runs and coding agents. An objective is free text somebody may have pasted
/// from anywhere.
pub fn render(subject: &ReportSubject<'_>) -> String {
    let started = crate::loops::schedule::from_ms(subject.started_at_ms)
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_else(|| "unknown".to_string());
    format!(
        "<!-- exec-loop-run:v1 run_id=\"{run}\" loop_id=\"{loop_id}\" -->\n\
         # {name}\n\n\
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
        loop_id = escape_inline(subject.loop_id),
        name = escape_inline(subject.loop_name),
        trigger = escape_inline(subject.trigger),
        started = started,
        limit = format_duration(subject.max_run_seconds),
        objective = escape_block(subject.objective),
    )
}

/// Write the report atomically into a worktree and return what to record.
///
/// A partially written report is worse than none: it is a file a person will read
/// and believe, and one a later Run may act on. The temporary sibling plus rename
/// means a reader sees either the previous content or the complete new content,
/// never a prefix.
pub fn write(
    worktree: &Path,
    relative: &str,
    contents: &str,
) -> Result<ReportRecord, std::io::Error> {
    if contents.len() > MAX_REPORT_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "report exceeds its bound",
        ));
    }
    let components =
        split_components(relative).ok_or_else(|| refuse("report path escapes the worktree"))?;
    let (name, parents) = components
        .split_last()
        .ok_or_else(|| refuse("report path escapes the worktree"))?;
    // Every component is walked and checked before anything is created, so a
    // repository that ships `.exec` as a link to somewhere else on the Mac
    // cannot redirect this write out of the Run's own worktree.
    let directory = descend(worktree, parents, true)?;
    directory.write_atomic(name, contents.as_bytes())?;
    Ok(ReportRecord {
        relative_path: relative.to_string(),
        byte_length: contents.len() as i64,
        sha256: digest(contents.as_bytes()),
        // Filled in by the caller once the report is committed on the Run's
        // branch, which is what makes it outlive this directory.
        commit_sha: None,
    })
}

fn digest(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// Neutralize Markdown control characters in a single-line value.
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

/// Render a multi-line value as a quoted block.
///
/// Quoting preserves the person's words exactly while making it impossible for a
/// heading, list, or HTML comment inside them to restructure the document around
/// them.
fn escape_block(value: &str) -> String {
    let quoted: Vec<String> = value
        .lines()
        .map(|line| {
            let cleaned: String = line.chars().filter(|c| !c.is_control()).collect();
            // The first line of this file is a machine-readable marker inside an
            // HTML comment. If an objective could open or close a comment, it
            // could forge one, so the two delimiters are broken with a Markdown
            // escape: the reader still sees the characters the person wrote, and
            // no parser sees a comment.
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
        s if s % 3600 == 0 && s >= 3600 => {
            let hours = s / 3600;
            if hours == 1 {
                "1 hour".to_string()
            } else {
                format!("{hours} hours")
            }
        }
        s if s % 60 == 0 => format!("{} minutes", s / 60),
        s => format!("{s} seconds"),
    }
}
