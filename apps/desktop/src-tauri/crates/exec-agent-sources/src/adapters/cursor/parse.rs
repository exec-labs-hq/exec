//! Parsing for Cursor agent transcripts.
//!
//! A transcript is one row per message (`role` plus typed `message.content` blocks) and
//! nothing else: no ids, no timestamps and no folder. So rows are keyed by where they sit
//! in the file, events take the file's modified time, and the project is found from the
//! encoded name of the directory the transcript lives in. A person's request is the text
//! inside `<user_query>`; other user text is context Cursor attached.

use std::path::Path;
use std::time::UNIX_EPOCH;

use serde_json::Value;

use super::identity::{DISPLAY_NAME, HARNESS_ID};
use super::workspace::decode_workspace;
use crate::blocks::{blocks, emit, Block};
use crate::contracts::{NormalizedTrajectory, SourceError};
use crate::jsonl::for_each_json_line;
use crate::session::SessionBuilder;
use crate::values::{read_json_file, unwrap_user_query};

pub fn parse_cursor_file(
    path: &Path,
    session_id: &str,
    start_offset: u64,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    parse_cursor_transcript(path, session_id, start_offset, Path::new("/"))
}

/// [`parse_cursor_file`] resolving the project against the folders under `fs_root`.
pub fn parse_cursor_transcript(
    path: &Path,
    session_id: &str,
    start_offset: u64,
    fs_root: &Path,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    let mut session =
        SessionBuilder::new(HARNESS_ID, DISPLAY_NAME, session_id).default_time(modified_ms(path));
    if let Some(folder) = trusted_workspace(path).or_else(|| {
        project_directory(path)
            .and_then(|dir| dir.file_name()?.to_str())
            .and_then(|name| decode_workspace(fs_root, name))
            .map(|folder| folder.to_string_lossy().to_string())
    }) {
        session.workspace(&folder);
    }
    let mut previous_reply: Option<Value> = None;
    let resume = for_each_json_line(path, start_offset, |offset, record| {
        read_record(&mut session, &mut previous_reply, offset, record);
    })?;
    Ok((session.finish(), resume))
}

fn read_record(
    session: &mut SessionBuilder,
    previous_reply: &mut Option<Value>,
    offset: u64,
    record: &Value,
) {
    let Some(role @ ("user" | "assistant")) = record.get("role").and_then(Value::as_str) else {
        return;
    };
    let Some(content) = record.pointer("/message/content") else {
        return;
    };
    // Cursor sometimes writes the same reply twice in a row.
    if role == "assistant" {
        if previous_reply.as_ref() == Some(content) {
            return;
        }
        *previous_reply = Some(content.clone());
    } else {
        *previous_reply = None;
    }
    let blocks = blocks(content)
        .into_iter()
        .filter_map(|block| match block {
            Block::Text(text) if role == "user" => unwrap_user_query(&text).map(Block::Text),
            other => Some(other),
        })
        .collect();
    emit(session, &format!("o{offset}"), 0, role, blocks);
}

/// `<project>` in `.../projects/<project>/agent-transcripts/<id>/<id>.jsonl`.
fn project_directory(path: &Path) -> Option<&Path> {
    path.ancestors().nth(3)
}

fn trusted_workspace(path: &Path) -> Option<String> {
    let marker = read_json_file(&project_directory(path)?.join(".workspace-trusted"))?;
    let folder = marker.get("workspacePath")?.as_str()?;
    folder.starts_with('/').then(|| folder.to_string())
}

fn modified_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_millis() as i64)
}
