//! Immutable, complete snapshots of Exec conversation history for session forks.

use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;
use exec_domain::store::artifacts::ArtifactStore;
use exec_domain::store::ledger::{LedgerContentBlock, LedgerItem};
use exec_domain::store::Store;

pub struct Sources<'a> {
    pub store: &'a Store,
    pub artifacts: &'a ArtifactStore,
    pub output_dir: &'a Path,
}

const PAGE: i64 = 500;
const CHUNK: u64 = 256 * 1024;

#[path = "handoff_export/artifact.rs"]
mod artifact;
use artifact::artifact_output;

pub(super) fn failure() -> ServiceError {
    ServiceError::new(
        "handoff_export_failed",
        "The earlier session could not be exported. Try forking again.",
        false,
    )
}

fn fenced(out: &mut impl Write, body: &str) -> std::io::Result<()> {
    let longest = body
        .split(|c| c != '`')
        .map(str::len)
        .max()
        .unwrap_or(0)
        .max(2);
    let ticks = "`".repeat(longest + 1);
    writeln!(out, "{ticks}text\n{body}\n{ticks}\n")
}

/// Publish only a successful, private snapshot. Each fork keeps its own history.
pub(super) fn write_snapshot(
    output_dir: &Path,
    render: impl FnOnce(&mut BufWriter<std::fs::File>) -> Result<(), ServiceError>,
) -> Result<PathBuf, ServiceError> {
    write_snapshot_with_extension(output_dir, "md", render)
}

fn write_snapshot_with_extension(
    output_dir: &Path,
    extension: &str,
    render: impl FnOnce(&mut BufWriter<std::fs::File>) -> Result<(), ServiceError>,
) -> Result<PathBuf, ServiceError> {
    std::fs::create_dir_all(output_dir).map_err(|_| failure())?;
    let name = uuid::Uuid::new_v4().simple().to_string();
    let target = output_dir.join(format!("{name}.{extension}"));
    let temp = output_dir.join(format!(".{name}.partial"));
    let result = (|| {
        let file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|_| failure())?;
        let mut out = BufWriter::new(file);
        render(&mut out)?;
        out.flush().map_err(|_| failure())?;
        std::fs::rename(&temp, &target).map_err(|_| failure())?;
        Ok(target)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

fn render_block(
    src: &Sources,
    user_id: &str,
    block: &LedgerContentBlock,
    out: &mut impl Write,
    artifacts: &mut std::collections::HashSet<String>,
) -> Result<(), ServiceError> {
    let storage = serde_json::to_value(block).map_err(|_| failure())?["storage"].clone();
    writeln!(
        out,
        "**{}** (block {}, complete: {})\n",
        block.semantic_type, block.block_key, block.complete
    )
    .map_err(|_| failure())?;
    if let Some(metadata) = &block.metadata {
        fenced(out, &metadata.to_string()).map_err(|_| failure())?;
    }
    match storage["kind"].as_str() {
        Some("artifact") => {
            let id = storage["artifactId"].as_str().ok_or_else(failure)?;
            artifacts.insert(id.to_string());
            artifact_output(src, user_id, id, out)
        }
        Some("inline_text") => {
            fenced(out, storage["text"].as_str().ok_or_else(failure)?).map_err(|_| failure())
        }
        Some("inline_json") => fenced(
            out,
            &serde_json::to_string_pretty(&storage["value"]).map_err(|_| failure())?,
        )
        .map_err(|_| failure()),
        _ => fenced(out, &storage["target"].to_string()).map_err(|_| failure()),
    }
}

fn render_item(
    src: &Sources,
    user_id: &str,
    item: &LedgerItem,
    out: &mut impl Write,
) -> Result<(), ServiceError> {
    if matches!(item.kind.as_str(), "state" | "usage") {
        return Ok(());
    }
    writeln!(
        out,
        "## [{}] {}\n\nItem: {}\nTurn: {:?}\nParent: {:?}\n",
        item.sequence, item.kind, item.id, item.turn_id, item.parent_item_id
    )
    .map_err(|_| failure())?;
    if let Some(text) = item.text_content.as_deref() {
        fenced(out, text).map_err(|_| failure())?;
    }
    if let Some(payload) = item.payload_json.as_deref() {
        fenced(out, payload).map_err(|_| failure())?;
    }
    let mut artifacts = std::collections::HashSet::new();
    for block in &item.content_blocks {
        render_block(src, user_id, block, out, &mut artifacts)?;
    }
    let mut more = item.content_blocks_truncated;
    let mut after = item.content_blocks.last().map(|b| b.ordinal).unwrap_or(-1);
    while more {
        let (blocks, has_more) = src
            .store
            .content_blocks_page(user_id, &item.id, after, 64)
            .map_err(|_| failure())?;
        let last = blocks.last().ok_or_else(failure)?;
        after = last.ordinal;
        for block in &blocks {
            render_block(src, user_id, block, out, &mut artifacts)?;
        }
        more = has_more;
    }
    // Pasted prompt text is linked to its user message as an attachment, without
    // a content block. Include these links as well, without duplicating outputs.
    for attachment in src
        .store
        .item_artifacts(user_id, &item.id)
        .map_err(|_| failure())?
    {
        if artifacts.insert(attachment.artifact_id.clone()) {
            writeln!(out, "**Attached content**\n").map_err(|_| failure())?;
            artifact_output(src, user_id, &attachment.artifact_id, out)?;
        }
    }
    Ok(())
}

pub fn export_conversation(
    src: &Sources,
    user_id: &str,
    conversation_id: &str,
    title: &str,
) -> Result<PathBuf, ServiceError> {
    let safe = !conversation_id.is_empty()
        && conversation_id.len() <= 128
        && conversation_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !safe {
        return Err(failure());
    }
    let binding = src
        .store
        .conversation_binding(user_id, conversation_id)
        .map_err(|_| failure())?
        .ok_or_else(failure)?;
    write_snapshot(src.output_dir, |out| {
        writeln!(out, "# Exec conversation transcript\n\nTitle: {title}\n\nMessages, tool inputs, outputs and status, in ledger order.\n").map_err(|_| failure())?;
        let mut after = 0;
        let mut count = 0;
        loop {
            let page = src
                .store
                .conversation_timeline(user_id, conversation_id, after, PAGE)
                .map_err(|_| failure())?;
            if page.is_empty() || page[0].sequence > binding.last_sequence {
                break;
            }
            for item in &page {
                if item.sequence > binding.last_sequence {
                    break;
                }
                render_item(src, user_id, item, out)?;
                after = item.sequence;
                count += 1;
            }
            if after >= binding.last_sequence {
                break;
            }
        }
        if count == 0 {
            return Err(failure());
        }
        Ok(())
    })
}

#[cfg(test)]
#[path = "handoff_export/tests.rs"]
mod tests;
