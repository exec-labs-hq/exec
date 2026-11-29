//! Routes MCP `canvas_*` tools to the real headless Studio `host.mjs` Yjs + Skia engine.

use exec_mcp_protocol::tool::{ErrorCode, ToolError, ToolOutcome};
use serde_json::{json, Map, Value};

use super::{req_id, CanvasEditorManager};
use crate::remote_tools::CallerScope;

impl CanvasEditorManager {
    pub(super) fn execute_real_canvas_tool(
        &self,
        scope: &CallerScope,
        tool: &str,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        match tool {
            "canvas_list" => Ok(json!({ "canvases": self.list_for_scope(scope) }).into()),
            "canvas_tools" | "canvas_tool_schema" => {
                let disc = if tool == "canvas_tools" {
                    "tool_catalog"
                } else {
                    "tool_schema"
                };
                let mut inner = args.clone();
                inner.remove("canvas");
                Ok(self
                    .studio_host
                    .call(
                        "tool.discover",
                        json!({
                            "tool": disc,
                            "args": inner,
                            "allowDrawing": true,
                            "allowDrawingWrites": true,
                            "allowDrawingHistory": true,
                        }),
                        None,
                    )?
                    .into())
            }
            "canvas_open" => self.open_or_create_real_canvas(scope, args, false),
            "video_open" => self.open_or_create_real_canvas(scope, args, true),
            "canvas_screenshot" => self.capture_real_canvas_screenshot(scope, args),
            "canvas_export_code" => {
                let (proj_id, blob_dir) = self.ensure_real_session_open(scope, req_id(args)?)?;
                let node_id = args
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "'id' required."))?;
                let fmt = args
                    .get("format")
                    .cloned()
                    .unwrap_or_else(|| json!("react-tailwind"));
                Ok(self
                    .studio_host
                    .call(
                        "export.code",
                        json!({ "projectId": proj_id, "nodeId": node_id, "format": fmt, "assets": "files" }),
                        Some(&blob_dir),
                    )?
                    .into())
            }
            "canvas_set_layout" => {
                let (proj_id, blob_dir) = self.ensure_real_session_open(scope, req_id(args)?)?;
                let id = args
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| ToolError::new(ErrorCode::InvalidArguments, "'id' required."))?;
                let mut calls = Vec::new();
                for (field, name) in [("layout", "set_layout"), ("child", "set_layout_child")] {
                    if let Some(obj) = args
                        .get(field)
                        .and_then(Value::as_object)
                        .filter(|o| !o.is_empty())
                    {
                        let mut sub = obj.clone();
                        sub.insert("id".into(), json!(id));
                        calls.push(json!({ "tool": name, "args": sub }));
                    }
                }
                let res = self.studio_host.call(
                    "tool.batch",
                    json!({ "projectId": proj_id, "calls": calls, "actor": "agent:mcp:remote" }),
                    Some(&blob_dir),
                )?;
                self.touch_doc_timestamp(scope, &proj_id);
                Ok(res.into())
            }
            "canvas_call" | "canvas_apply" => {
                let (proj_id, blob_dir) = self.ensure_real_session_open(scope, req_id(args)?)?;
                let name = args.get("name").and_then(Value::as_str).ok_or_else(|| {
                    ToolError::new(ErrorCode::InvalidArguments, "'name' required.")
                })?;
                let mut call_obj = json!({
                    "projectId": proj_id,
                    "tool": name,
                    "args": args.get("args").cloned().unwrap_or_else(|| json!({})),
                    "actor": "agent:mcp:remote",
                    "expect": if tool == "canvas_apply" { "write" } else { "read" },
                });
                if let Some(p) = args.get("page").and_then(Value::as_str) {
                    call_obj["pageId"] = json!(p);
                }
                let res = self
                    .studio_host
                    .call("tool.call", call_obj, Some(&blob_dir))?;
                if tool == "canvas_apply" {
                    self.touch_doc_timestamp(scope, &proj_id);
                }
                Ok(res.into())
            }
            "video_timeline_verify" => {
                let (proj_id, blob_dir) = self.ensure_real_session_open(scope, req_id(args)?)?;
                Ok(self
                    .studio_host
                    .call(
                        "timeline.verify",
                        json!({ "projectId": proj_id }),
                        Some(&blob_dir),
                    )?
                    .into())
            }
            "video_timeline_read"
            | "video_timeline_edit"
            | "video_motion_write"
            | "video_motion_blocks" => self.forward_curated_canvas_tool(scope, tool, args),
            _ if tool.starts_with("video_") => self.execute_real_video_tool(scope, tool, args),
            _ => self.forward_curated_canvas_tool(scope, tool, args),
        }
    }

    fn forward_curated_canvas_tool(
        &self,
        scope: &CallerScope,
        tool: &str,
        args: &Map<String, Value>,
    ) -> ToolOutcome {
        let (proj_id, blob_dir) = self.ensure_real_session_open(scope, req_id(args)?)?;
        let host_tool = match tool {
            "canvas_read" => "read_canvas_tree",
            "canvas_describe" => "describe_canvas_nodes",
            "canvas_query" => "query_canvas_nodes",
            "canvas_get_jsx" => "get_jsx",
            "canvas_render_jsx" => "render",
            "canvas_create_frame" => "create_canvas_frame",
            "canvas_update" => "update_canvas_nodes",
            "canvas_set_text" => "set_text_style",
            "canvas_set_fill" => "set_paints",
            "canvas_structure" => "structure_canvas_nodes",
            "canvas_variables" => "variables",
            "video_timeline_read" => "video_timeline_read",
            "video_timeline_edit" => "video_timeline_edit",
            "video_motion_write" => "video_motion_write",
            "video_motion_blocks" => "video_motion_blocks",
            _ => {
                return Err(ToolError::new(
                    ErrorCode::NotFound,
                    format!("Unknown '{tool}'."),
                ))
            }
        };
        let mut inner = args.clone();
        inner.remove("canvas");
        let (page_id, run_id) = (inner.remove("page"), inner.remove("run_id"));
        let mut call_obj = json!({
            "projectId": proj_id,
            "tool": host_tool,
            "args": inner,
            "actor": "agent:mcp:remote",
        });
        if let Some(p) = page_id {
            call_obj["pageId"] = p;
        }
        if let Some(r) = run_id {
            call_obj["runId"] = r;
        }
        let res = self
            .studio_host
            .call("tool.call", call_obj, Some(&blob_dir))?;
        self.touch_doc_timestamp(scope, &proj_id);
        Ok(res.into())
    }
}
