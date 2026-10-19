//! Content blocks as written by Anthropic-style agents (Claude Code, Cursor).
//!
//! A message's `content` is either plain text or a list of typed blocks. Only the blocks
//! that belong in a conversation record are returned: hidden reasoning, images and
//! bookkeeping blocks are left out.

use serde_json::Value;

use crate::session::SessionBuilder;
use crate::values::tool_input_summary;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Block {
    Text(String),
    ToolUse {
        name: String,
        summary: Option<String>,
    },
    ToolResult {
        text: Option<String>,
        is_error: bool,
    },
}

/// Adds one Anthropic-style message to `session`. See [`emit`].
pub fn add_message(session: &mut SessionBuilder, id: &str, at: i64, role: &str, content: &Value) {
    emit(session, id, at, role, blocks(content));
}

/// Adds `blocks` to `session`, each as its own event keyed `id` for the first and `id#n`
/// for the rest, so a message with several blocks keeps stable, distinct keys.
/// `role` is the author of text blocks: `"user"`, or anything else for the assistant.
/// Agents with their own part format map it to [`Block`]s and call this directly.
pub fn emit(session: &mut SessionBuilder, id: &str, at: i64, role: &str, blocks: Vec<Block>) {
    for (index, block) in blocks.into_iter().enumerate() {
        let key = if index == 0 {
            id.to_string()
        } else {
            format!("{id}#{index}")
        };
        match block {
            Block::Text(text) if role == "user" => session.user(&key, at, &text),
            Block::Text(text) => session.assistant(&key, at, &text),
            Block::ToolUse { name, summary } => {
                session.tool_use(&key, at, &name, summary.as_deref())
            }
            Block::ToolResult { text, is_error } => {
                session.tool_result(&key, at, text.as_deref(), is_error)
            }
        }
    }
}

pub fn blocks(content: &Value) -> Vec<Block> {
    match content {
        Value::String(text) => vec![Block::Text(text.clone())],
        Value::Array(items) => items.iter().filter_map(block).collect(),
        _ => Vec::new(),
    }
}

fn block(item: &Value) -> Option<Block> {
    match item.get("type").and_then(Value::as_str)? {
        "text" => Some(Block::Text(item.get("text")?.as_str()?.to_string())),
        "tool_use" => Some(Block::ToolUse {
            name: item.get("name")?.as_str()?.to_string(),
            summary: item.get("input").and_then(tool_input_summary),
        }),
        "tool_result" => Some(Block::ToolResult {
            text: item.get("content").and_then(result_text),
            is_error: item
                .get("is_error")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        }),
        _ => None,
    }
}

fn result_text(content: &Value) -> Option<String> {
    let text = match content {
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return None,
    };
    (!text.trim().is_empty()).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn plain_text_content_is_one_text_block() {
        assert_eq!(blocks(&json!("hi")), vec![Block::Text("hi".into())]);
    }

    #[test]
    fn keeps_text_tool_calls_and_results_and_drops_the_rest() {
        let content = json!([
            {"type": "thinking", "thinking": "hidden"},
            {"type": "text", "text": "Reading it."},
            {"type": "tool_use", "id": "t1", "name": "Read", "input": {"file_path": "/a.md"}},
            {"type": "tool_result", "tool_use_id": "t1", "content": [{"type": "text", "text": "one"}, {"type": "text", "text": "two"}], "is_error": true},
            {"type": "image", "source": {}},
        ]);
        assert_eq!(
            blocks(&content),
            vec![
                Block::Text("Reading it.".into()),
                Block::ToolUse {
                    name: "Read".into(),
                    summary: Some("/a.md".into())
                },
                Block::ToolResult {
                    text: Some("one\ntwo".into()),
                    is_error: true
                },
            ]
        );
    }

    #[test]
    fn an_empty_tool_result_has_no_text() {
        let content = json!([{"type": "tool_result", "tool_use_id": "t1", "content": ""}]);
        assert_eq!(
            blocks(&content),
            vec![Block::ToolResult {
                text: None,
                is_error: false
            }]
        );
    }
}
