//! Bounded, disk-only context used to continue an interrupted Goal Run.

use std::io::{self, Read};
use std::path::Path;

use crate::goal::GoalSlug;
use crate::store::ledger::MAX_TEXT_BYTES;

use super::report::safe_fs::Dir;
use super::run_dir::append_journal;

const MAX_PRIMING_BYTES: usize = MAX_TEXT_BYTES - 1024;
const MAX_JOURNAL_ENTRIES: usize = 12;
const MAX_ARTIFACT_BYTES: usize = 64 * 1024;

/// Read a replacement parent's first prompt from the durable Goal Run record.
///
/// The caller supplies identities resolved from SQLite. This function never
/// accepts a renderer filesystem path and follows no linked directory or file.
pub fn read_reseat_prompt(root: &Path, slug: &GoalSlug, run_id: &str) -> io::Result<String> {
    let run = run_directory(root, slug, run_id)?;
    let brief = read_text(&run, "brief.md")?;
    let tasks = read_text(&run, "tasks.md")?;
    let state = read_text(&run, "state.json")?;
    let journal = newest_journal_entries(&run)?;
    let mut prompt = format!(
        "Continue this durable Goal Run from its on-disk record.\n\n## Brief\n{brief}\n\n## Tasks\n{tasks}\n\n## State\n{state}\n"
    );
    for entry in journal {
        append_bounded(&mut prompt, &entry)?;
    }
    append_bounded(
        &mut prompt,
        "\nUse the durable record as the source of truth. Review the current worktree before making further changes.",
    )?;
    Ok(prompt)
}

/// Append the durable record that a replacement parent was created.
///
/// The caller invokes this only after it won the SQLite compare-and-set that
/// assigns the new parent, so no second parent can race this sequence choice.
pub fn append_reseat_journal(
    root: &Path,
    slug: &GoalSlug,
    run_id: &str,
    reseat_count: i64,
) -> io::Result<()> {
    let run = run_directory(root, slug, run_id)?;
    let journal = run.child("journal", false)?;
    let sequence = journal
        .entries()?
        .iter()
        .filter_map(|name| journal_sequence(name))
        .max()
        .unwrap_or(0)
        .checked_add(1)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "Run journal is full"))?;
    append_journal(
        root,
        slug.as_str(),
        run_id,
        sequence,
        "reseat",
        &format!("A replacement parent continued this Run (restart {reseat_count})."),
    )
    .map(|_| ())
}

fn run_directory(root: &Path, slug: &GoalSlug, run_id: &str) -> io::Result<Dir> {
    if run_id.is_empty()
        || run_id.len() > 128
        || !run_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Run identity is not valid",
        ));
    }
    let mut directory = Dir::open(root)?;
    for component in [".exec", "goals", slug.as_str(), "runs", run_id] {
        directory = directory.child(component, false)?;
    }
    Ok(directory)
}

fn read_text(directory: &Dir, name: &str) -> io::Result<String> {
    let file = directory.open_file(name)?;
    let length = file.metadata()?.len();
    if length > MAX_ARTIFACT_BYTES as u64 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Goal Run artifact exceeds its bound",
        ));
    }
    let mut bytes = Vec::with_capacity(length as usize);
    file.take(MAX_ARTIFACT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_ARTIFACT_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Goal Run artifact exceeds its bound",
        ));
    }
    String::from_utf8(bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Goal Run artifact is not text"))
}

fn newest_journal_entries(run: &Dir) -> io::Result<Vec<String>> {
    let journal = run.child("journal", false)?;
    let mut names = journal
        .entries()?
        .into_iter()
        .filter(|name| journal_sequence(name).is_some())
        .collect::<Vec<_>>();
    names.sort_by_key(|name| journal_sequence(name).expect("filtered journal entry"));
    let first = names.len().saturating_sub(MAX_JOURNAL_ENTRIES);
    names
        .into_iter()
        .skip(first)
        .map(|name| read_journal_entry(&journal, &name))
        .collect()
}

fn journal_sequence(name: &str) -> Option<u32> {
    let (sequence, remainder) = name.split_once('_')?;
    let kind = remainder.strip_suffix(".md")?;
    (!kind.is_empty() && sequence.len() >= 4 && sequence.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| sequence.parse().ok())?
}

fn read_journal_entry(journal: &Dir, name: &str) -> io::Result<String> {
    let body = read_text(journal, name)?;
    Ok(format!("\n## Journal {name}\n{body}\n"))
}

fn append_bounded(prompt: &mut String, addition: &str) -> io::Result<()> {
    if prompt.len().saturating_add(addition.len()) > MAX_PRIMING_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Goal Run context exceeds the continuation bound",
        ));
    }
    prompt.push_str(addition);
    Ok(())
}

#[cfg(test)]
#[path = "reseat/tests.rs"]
mod tests;
