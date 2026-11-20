//! Saved browser addresses of one Personal Task, read from receipts its own agents already hold.
//!
//! Native keeps no browser table. A page an agent opened is recorded by the harness in the owning
//! chat's ledger as the `browser_open` tool output, which carries `resourceId` and the verified
//! `owner` native captured. After a restart the live page is gone, and this reads that receipt back
//! so the person can explicitly reopen the address in a fresh page. A receipt is trusted only when
//! its owner names this account's own Task, the chat that holds it, and (for a worker chat) the
//! attempt the ledger recorded. The address must be a plain http(s) URL without credentials.
//! Nothing here grants tool access.

use super::OrchestrationService;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_CHATS: usize = 65;
const MAX_ITEMS_PER_CHAT: i64 = 64;
const MAX_PAGES: usize = 32;
const MAX_BLOCK_BYTES: i64 = 32_768;
const MAX_URL_BYTES: usize = 2_048;

/// The safe owner fields a receipt carries. Identifiers only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReceiptOwner {
    pub thread_id: String,
    pub task_id: String,
    pub source_conversation_id: String,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub worker_id: Option<String>,
    #[serde(default)]
    pub generation: Option<i64>,
}

/// One address the person may reopen. `resource_id` is the stable logical `browser:<uuid>`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedBrowserPage {
    pub resource_id: String,
    pub url: String,
    pub owner: ReceiptOwner,
}

/// The verified Task and its saved pages, for exactly one account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskBrowserPages {
    pub user_id: String,
    pub thread_id: String,
    pub task_id: String,
    #[serde(default)]
    pub writable: bool,
    pub pages: Vec<SavedBrowserPage>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    resource_id: String,
    url: String,
    owner: ReceiptOwner,
}

/// Who a chat is inside the Task: the root itself, or a worker attempt recorded by the ledger.
#[derive(Clone)]
struct Source {
    run_id: Option<String>,
    worker_id: Option<String>,
    generation: Option<i64>,
}

impl OrchestrationService {
    /// `None` when `thread_id` is not a live (not deleted) Personal Task of `user_id`.
    pub fn personal_browser_pages(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Option<TaskBrowserPages> {
        let connection = self.store.lock_connection().ok()?;
        let (task_id, writable) = task_root(&connection, user_id, thread_id)?;
        let sources = chats(&connection, user_id, &task_id)?;
        let mut pages: Vec<SavedBrowserPage> = Vec::new();
        for (chat, source) in &sources {
            for receipt in receipts(&connection, user_id, chat) {
                if pages.len() >= MAX_PAGES {
                    break;
                }
                let Some(page) = admit(receipt, chat, source, thread_id, &task_id) else {
                    continue;
                };
                if pages
                    .iter()
                    .all(|saved| saved.resource_id != page.resource_id)
                {
                    pages.push(page);
                }
            }
        }
        pages.sort_by(|left, right| left.resource_id.cmp(&right.resource_id));
        Some(TaskBrowserPages {
            user_id: user_id.to_owned(),
            thread_id: thread_id.to_owned(),
            task_id,
            writable,
            pages,
        })
    }
}

fn task_root(connection: &Connection, user_id: &str, thread_id: &str) -> Option<(String, bool)> {
    connection
        .query_row(
            "SELECT c.id, c.archived_at IS NULL AND t.state='active' FROM conversations c JOIN threads t ON t.id=c.thread_id \
              WHERE c.thread_id=?1 AND c.user_id=?2 AND t.user_id=?2 AND c.purpose='personal' \
                AND t.kind='task' AND t.repository_id IS NULL AND t.loop_id IS NULL \
                AND c.deleted_at IS NULL AND t.deleted_at IS NULL \
                AND NOT EXISTS(SELECT 1 FROM orchestration_worker_attempts a \
                  JOIN orchestration_workers w ON w.id=a.worker_id \
                 WHERE a.child_conversation_id=c.id AND w.parent_worker_id IS NOT NULL)",
            params![thread_id, user_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()
}

/// The root and every worker chat of this Task's runs, each with the attempt the ledger recorded.
fn chats(connection: &Connection, user_id: &str, root: &str) -> Option<Vec<(String, Source)>> {
    let mut chats = vec![(
        root.to_owned(),
        Source {
            run_id: None,
            worker_id: None,
            generation: None,
        },
    )];
    let mut statement = connection
        .prepare(
            "SELECT a.child_conversation_id, w.run_id, w.id, a.generation \
               FROM orchestration_worker_attempts a \
               JOIN orchestration_workers w ON w.id=a.worker_id \
               JOIN runs r ON r.id=w.run_id \
              WHERE r.parent_conversation_id=?1 AND r.user_id=?2 AND a.child_conversation_id IS NOT NULL \
                AND w.parent_worker_id IS NOT NULL \
              ORDER BY a.rowid DESC LIMIT ?3",
        )
        .ok()?;
    let rows = statement
        .query_map(params![root, user_id, MAX_CHATS as i64 - 1], |row| {
            Ok((
                row.get::<_, String>(0)?,
                Source {
                    run_id: Some(row.get(1)?),
                    worker_id: Some(row.get(2)?),
                    generation: Some(row.get(3)?),
                },
            ))
        })
        .ok()?;
    chats.extend(rows.flatten());
    Some(chats)
}

/// Succeeded `browser_open` outputs of one chat, newest first, as parsed receipts.
fn receipts(connection: &Connection, user_id: &str, chat: &str) -> Vec<Receipt> {
    let Ok(mut items) = connection.prepare(
        "SELECT id, json_extract(payload_json,'$.label') FROM conversation_items \
          WHERE conversation_id=?1 AND user_id=?2 AND source='harness' AND semantic_type='tool.call' \
            AND normalized_status='succeeded' AND deleted_at IS NULL \
          ORDER BY sequence DESC LIMIT ?3",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = items.query_map(params![chat, user_id, MAX_ITEMS_PER_CHAT], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
    }) else {
        return Vec::new();
    };
    let ids: Vec<String> = rows
        .flatten()
        .filter(|(_, label)| label.as_deref().is_some_and(is_browser_open))
        .map(|(id, _)| id)
        .collect();
    let Ok(mut blocks) = connection.prepare(
        "SELECT inline_text, inline_json FROM conversation_item_content_blocks \
          WHERE conversation_item_id=?1 AND user_id=?2 AND semantic_type='tool.output' AND complete=1 \
            AND COALESCE(length(inline_text),0)<=?3 AND COALESCE(length(inline_json),0)<=?3 LIMIT 4",
    ) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for id in ids {
        let Ok(rows) = blocks.query_map(params![id, user_id, MAX_BLOCK_BYTES], |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
            ))
        }) else {
            continue;
        };
        for (text, json) in rows.flatten() {
            if let Some(receipt) = text.or(json).and_then(|raw| find_receipt(&raw, 0)) {
                found.push(receipt);
            }
        }
    }
    found
}

/// `browser_open`, optionally behind a namespace such as `mcp__exec__` or `exec.`.
fn is_browser_open(label: &str) -> bool {
    label == "browser_open"
        || label
            .strip_suffix("browser_open")
            .is_some_and(|prefix| prefix.ends_with(['_', '.', ':', '/', '-']))
}

/// Harnesses wrap the MCP text differently: accept the receipt as JSON, or inside a text part.
fn find_receipt(raw: &str, depth: usize) -> Option<Receipt> {
    if depth > 4 {
        return None;
    }
    let value: Value = serde_json::from_str(raw).ok()?;
    find_in(&value, depth)
}

fn find_in(value: &Value, depth: usize) -> Option<Receipt> {
    match value {
        Value::Object(map) => {
            if map.contains_key("resourceId") && map.contains_key("owner") {
                return serde_json::from_value(value.clone()).ok();
            }
            map.values().find_map(|inner| find_in(inner, depth + 1))
        }
        Value::Array(items) => items.iter().find_map(|inner| find_in(inner, depth + 1)),
        Value::String(text) if depth <= 4 => find_receipt(text, depth + 1),
        _ => None,
    }
}

fn admit(
    receipt: Receipt,
    chat: &str,
    source: &Source,
    thread_id: &str,
    task_id: &str,
) -> Option<SavedBrowserPage> {
    let owner = &receipt.owner;
    let id_ok = receipt
        .resource_id
        .strip_prefix("browser:")
        .is_some_and(|uuid| uuid::Uuid::parse_str(uuid).is_ok());
    let bound = owner.thread_id == thread_id
        && owner.task_id == task_id
        && owner.source_conversation_id == chat
        && owner.worker_id == source.worker_id
        && owner.generation == source.generation
        && (source.run_id.is_none() || owner.run_id == source.run_id);
    let url = safe_address(&receipt.url)?;
    if !(id_ok && bound) {
        return None;
    }
    Some(SavedBrowserPage {
        resource_id: receipt.resource_id,
        url,
        owner: receipt.owner,
    })
}

/// A plain http(s) address a person can reopen: no credentials, bounded, normalized.
pub fn safe_address(raw: &str) -> Option<String> {
    if raw.len() > MAX_URL_BYTES || raw.chars().any(char::is_control) {
        return None;
    }
    let url = url::Url::parse(raw).ok()?;
    let plain = matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none();
    plain.then(|| url.to_string())
}
