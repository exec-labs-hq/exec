//! Source-content retention policy for normalized events.

use exec_agent_sources::NormalizedEvent;
use exec_memory_protocol::types::ContentLevel;

pub(super) fn map_event_content(
    event: &NormalizedEvent,
    level: ContentLevel,
) -> (Option<String>, Option<String>, Option<serde_json::Value>) {
    match level {
        ContentLevel::Metadata => (None, None, None),
        ContentLevel::VisibleContent => {
            if event.event_kind == "tool_use"
                || event.event_kind == "tool_result"
                || (event.tool_name.is_some() && event.role.as_deref() != Some("user"))
            {
                (None, None, None)
            } else {
                (event.visible_content.clone(), None, None)
            }
        }
        ContentLevel::ToolsAndOutput => (
            event.visible_content.clone(),
            event.result_summary.clone(),
            event
                .metadata_json
                .as_deref()
                .and_then(|json| serde_json::from_str(json).ok()),
        ),
    }
}
