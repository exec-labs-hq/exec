//! The folders an Antigravity conversation was opened in, as the app itself recorded them.
//!
//! Every Antigravity root (`~/.gemini/antigravity`, `antigravity-cli`, `antigravity-ide`)
//! keeps a `conversation_summaries.db` beside its `brain/` folder, with each conversation's
//! `workspace_uris`. That is authoritative, unlike the folders a transcript's tool calls
//! happen to touch, and it covers conversations that never ran a tool.

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags};

use crate::values::percent_decode;

/// Folders for `conversation_id`, from the summaries database of the root that holds
/// `transcript` (`<root>/brain/<id>/.system_generated/logs/transcript.jsonl`). Empty when
/// there is no database, no row, or no file URI. This is optional context, so any read
/// problem gives no folders rather than failing the scan.
pub fn summary_folders(transcript: &Path, conversation_id: &str) -> Vec<String> {
    let Some(root) = transcript.ancestors().nth(5) else {
        return Vec::new();
    };
    let database = root.join("conversation_summaries.db");
    if !database.is_file() {
        return Vec::new();
    }
    read_uris(&database, conversation_id)
        .map(|uris| folders_from_uris(&uris))
        .unwrap_or_default()
}

fn read_uris(database: &Path, conversation_id: &str) -> Option<String> {
    let conn = Connection::open_with_flags(
        database,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    conn.query_row(
        "SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?1",
        params![conversation_id],
        |row| row.get::<_, String>(0),
    )
    .ok()
}

/// `["file:///a/b", ...]` as folders. Anything that is not a `file://` URI is dropped.
fn folders_from_uris(json: &str) -> Vec<String> {
    let Ok(uris) = serde_json::from_str::<Vec<String>>(json) else {
        return Vec::new();
    };
    let mut folders: Vec<String> = Vec::new();
    for uri in uris {
        let Some(path) = uri.strip_prefix("file://") else {
            continue;
        };
        let folder = percent_decode(path);
        if folder.starts_with('/') && !folders.contains(&folder) {
            folders.push(folder);
        }
    }
    folders
}
