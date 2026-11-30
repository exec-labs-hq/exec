//! A folder's agent instructions: the text of `AGENTS.md` outside Exec's managed block, plus an
//! optional `CLAUDE.md` import so every coding agent reads the same words.
//!
//! The person edits one plain text box. Everything between Exec's own markers is carried over
//! untouched, links and FIFOs are never followed, and all operations stay pinned to the folder.
use std::io::Read;
use std::path::Path;

use serde::Serialize;

use crate::reliability::ServiceError;

use super::agent_instructions_format::{
    has_unfenced_exec_marker, person_text, render_agents_md, render_claude_import, split,
    split_bounded, uses_crlf,
};
use super::agent_instructions_io::{
    conflict, delete_leaf, ensure_absent, not_plain_text, read_err, read_leaf, write_leaf,
};
use super::agent_instructions_scope::{PinnedFolder, MAX_STYLE_BYTES};
use super::inspection::SNIFF;

pub const AGENTS_FILE: &str = "AGENTS.md";
pub const CLAUDE_FILE: &str = "CLAUDE.md";
/// Room for a long hand-written `AGENTS.md`, small enough to read and save in one piece.
pub const MAX_INSTRUCTIONS_BYTES: usize = 64_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentInstructions {
    /// The text the person edits: the file without Exec's managed block.
    pub content: String,
    /// Whether `AGENTS.md` exists yet.
    pub exists: bool,
    /// Lowercase hex SHA-256 of the full on-disk `AGENTS.md` bytes, when present.
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoundedStyleRead {
    pub content: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct SaveInstructionsOptions<'a> {
    pub expected_sha256: Option<&'a str>,
    pub check_expected_sha256: bool,
    pub write_claude_import: bool,
    pub max_bytes: usize,
}

fn refuse(code: &str, message: &str) -> ServiceError {
    ServiceError::new(code, message, false)
}

pub fn read_agent_instructions(folder: &Path) -> Result<AgentInstructions, ServiceError> {
    let pinned = PinnedFolder::open(folder)?;
    read_agent_instructions_in(&pinned)
}

pub fn read_agent_instructions_in(
    folder: &PinnedFolder,
) -> Result<AgentInstructions, ServiceError> {
    let Some(read) = read_leaf(folder, AGENTS_FILE)? else {
        return Ok(AgentInstructions {
            content: String::new(),
            exists: false,
            sha256: None,
        });
    };
    let nl = if uses_crlf(&read.text) { "\r\n" } else { "\n" };
    let (before, _, after) = split(&read.text)?;
    Ok(AgentInstructions {
        content: person_text(before, after, nl),
        exists: true,
        sha256: Some(read.sha256),
    })
}

pub fn read_bounded_style_instructions(
    folder: &Path,
    prefix_cap: usize,
) -> Result<Option<BoundedStyleRead>, ServiceError> {
    let Ok(pinned) = PinnedFolder::open(folder) else {
        return Ok(None);
    };
    let Some((mut file, meta)) = pinned.open_regular(AGENTS_FILE)? else {
        return Ok(None);
    };
    let cap = prefix_cap.max(MAX_INSTRUCTIONS_BYTES);
    let mut buf = Vec::with_capacity(meta.len().min(cap as u64) as usize);
    (&mut file)
        .take(cap as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(|_| read_err(AGENTS_FILE))?;
    let mut truncated = meta.len() > buf.len() as u64;
    if buf.len() > cap {
        buf.truncate(cap);
        truncated = true;
    }
    if buf[..buf.len().min(SNIFF)].contains(&0) {
        return Err(not_plain_text(AGENTS_FILE));
    }
    let raw = match std::str::from_utf8(&buf) {
        Ok(valid) => valid,
        Err(err) if truncated && err.error_len().is_none() => {
            std::str::from_utf8(&buf[..err.valid_up_to()])
                .map_err(|_| not_plain_text(AGENTS_FILE))?
        }
        Err(_) => return Err(not_plain_text(AGENTS_FILE)),
    };
    let nl = if uses_crlf(raw) { "\r\n" } else { "\n" };
    let (before, _, after) = split_bounded(raw, truncated)?;
    let content = person_text(before, after, nl);
    if content.is_empty() {
        return Ok(None);
    }
    Ok(Some(BoundedStyleRead { content, truncated }))
}

pub fn save_agent_instructions(
    folder: &Path,
    content: &str,
) -> Result<AgentInstructions, ServiceError> {
    let pinned = PinnedFolder::open(folder)?;
    save_agent_instructions_in(
        &pinned,
        content,
        SaveInstructionsOptions {
            expected_sha256: None,
            check_expected_sha256: false,
            write_claude_import: true,
            max_bytes: MAX_INSTRUCTIONS_BYTES,
        },
        &|| Ok(()),
    )
}

pub fn save_agent_instructions_in(
    folder: &PinnedFolder,
    content: &str,
    options: SaveInstructionsOptions<'_>,
    before_commit: &dyn Fn() -> Result<(), ServiceError>,
) -> Result<AgentInstructions, ServiceError> {
    let person = content.trim();
    if person.len() > options.max_bytes {
        let msg = if options.max_bytes <= MAX_STYLE_BYTES {
            "This style is too long to save."
        } else {
            "These instructions are too long to save."
        };
        return Err(refuse("instructions_too_large", msg));
    }
    if has_unfenced_exec_marker(person) {
        return Err(refuse(
            "invalid_instructions",
            "Remove the Exec marker lines from the text.",
        ));
    }
    let existing_agents = read_leaf(folder, AGENTS_FILE)?;
    if options.check_expected_sha256 {
        match (
            existing_agents.as_ref().map(|r| r.sha256.as_str()),
            options.expected_sha256,
        ) {
            (None, None) => {}
            (Some(actual), Some(expected)) if actual == expected => {}
            _ => return Err(conflict(AGENTS_FILE)),
        }
    }
    let next_agents = render_agents_md(person, existing_agents.as_ref().map(|r| r.text.as_str()))?;
    let claude_plan = if options.write_claude_import && !person.is_empty() {
        let existing_claude = read_leaf(folder, CLAUDE_FILE)?;
        let rendered = render_claude_import(existing_claude.as_ref().map(|r| r.text.as_str()));
        Some((existing_claude, rendered))
    } else {
        None
    };
    let Some(agents_body) = next_agents else {
        if let Some(existing) = existing_agents.as_ref() {
            delete_leaf(folder, AGENTS_FILE, existing, before_commit)?;
        } else {
            before_commit()?;
            ensure_absent(folder, AGENTS_FILE)?;
        }
        return Ok(AgentInstructions {
            content: String::new(),
            exists: false,
            sha256: None,
        });
    };
    write_leaf(
        folder,
        AGENTS_FILE,
        &agents_body,
        existing_agents.as_ref(),
        before_commit,
    )?;
    if let Some((existing_claude, Some(claude_body))) = claude_plan {
        write_leaf(
            folder,
            CLAUDE_FILE,
            &claude_body,
            existing_claude.as_ref(),
            &|| Ok(()),
        )?;
    }
    read_agent_instructions_in(folder)
}
#[cfg(test)]
#[path = "agent_instructions_tests.rs"]
mod tests;
