//! Public `canvas_*` call -> host operation plan. Native strips only the verified
//! identity fields (`canvas`, `run_id`, `page`) and never interprets scene data;
//! the host's strict ToolDefs validate and execute (contracts 3.8, 10.1).
//! Host names and fields were read from the root host stage
//! (/tmp/exec-canvas-s9-root-host-20261010/packages/studio/packages/{tools/src/adapters,
//! core/src/tools,host/src/protocol.ts}):
//!  - `get_jsx` input {id,path?}: `path` is never forwarded (public schema has no `path`; the
//!    host also refuses it). Output {id,name,jsx,truncated?,totalLength?} at 12,000 chars is
//!    returned UNCHANGED.
//!  - `render` input {jsx,parent_id?,replace_id?,insert_index?,x?,y?}; the public schema omits
//!    insert_index, so the top-level allow-list refuses it before routing.
//!  - host ids (projectId, runId, pageId, nodeId) are 1..=128; public ids allow 512.
//!  - `screenshot` {projectId,nodeId?,pageId?,maxSide} and `export.code` {projectId,nodeId,format}
//!    carry no actor/runId; tool.call/tool.batch carry {projectId,tool|calls,args,actor,runId?,pageId?}.
use serde_json::{Map, Value};

use exec_domain::reliability::ServiceError;

use crate::studio::host::errors;

pub(super) use exec_mcp_protocol::canvas::CANVAS_TOOLS as TOOLS;

/// Host `id` schema maximum (host/src/schema.ts). Longer public ids are refused here, not truncated.
pub(super) const HOST_ID_MAX: usize = 128;

pub(super) enum Kind {
    /// Native owns it: discovery, create/open (authorize_studio_worktrees first).
    Native,
    /// The three generation tools: `generation_call`, over the one shared runner.
    Generation,
    /// Native media/video tools: `video_call` (`canvas_media_probe`, `canvas_media_frame`).
    Video,
    Host,
}

pub(super) fn kind(tool: &str) -> Option<Kind> {
    Some(match tool {
        "canvas_list" | "canvas_open" => Kind::Native,
        "canvas_models"
        | "canvas_generate_image"
        | "canvas_generate_audio"
        | "canvas_generation_status" => Kind::Generation,
        "canvas_media_probe" | "canvas_media_frame" => Kind::Video,
        _ if TOOLS.contains(&tool) => Kind::Host,
        _ => return None,
    })
}

pub(super) enum Call {
    Tool {
        tool: &'static str,
        args: Value,
    },
    /// A tool the agent named through `canvas_call` (reads) or `canvas_apply` (writes). The host refuses a name
    /// that is not on its allow-list and a tool that does not match the door (`plan.mutating`).
    Named {
        tool: String,
        args: Value,
    },
    /// One host `tool.batch`: validated together, committed once, all or nothing.
    Batch(Vec<(&'static str, Value)>),
    /// Host operations that are not curated tools (`screenshot`, `export.code`).
    Op {
        op: &'static str,
        args: Value,
    },
}

#[derive(PartialEq, Eq, Debug)]
pub(super) enum Output {
    Value,
    /// `{png,width,height}` -> ToolImage + `{width,height}`; 480 KiB decoded / 640 KiB base64.
    Image,
    /// `{code}`; 256 KiB UTF-8 on the MCP path (native UI export keeps 8 MiB).
    Code,
    /// Batch `[list_variables {count,variables}, list_collections {count,collections}]`
    /// combined by `combine_variables` as `{count,variables,collections}` (contracts 3.6).
    Variables,
}

pub(super) struct Plan {
    pub(super) call: Call,
    /// Public `page` (engine CANVAS id) forwarded as host `pageId`.
    pub(super) page: Option<String>,
    pub(super) mutating: bool,
    pub(super) output: Output,
}

/// Top-level keys each descriptor declares: the same single source as the catalog.
pub(super) fn declared_keys(schema: &Value) -> Vec<String> {
    let mut keys: Vec<String> = schema
        .get("properties")
        .and_then(Value::as_object)
        .map(|properties| properties.keys().cloned().collect())
        .unwrap_or_default();
    for union in ["oneOf", "anyOf"] {
        for variant in schema
            .get(union)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            keys.extend(declared_keys(variant));
        }
    }
    keys.sort();
    keys.dedup();
    keys
}

fn text(arguments: &Map<String, Value>, key: &str) -> Result<Option<String>, ServiceError> {
    match arguments.get(key) {
        None => Ok(None),
        Some(Value::String(value)) if !value.is_empty() && value.len() <= HOST_ID_MAX => {
            Ok(Some(value.clone()))
        }
        Some(_) => Err(errors::invalid()),
    }
}

fn copy(arguments: &Map<String, Value>, keys: &[&str]) -> Value {
    Value::Object(
        keys.iter()
            .filter_map(|key| {
                arguments
                    .get(*key)
                    .map(|value| ((*key).to_owned(), value.clone()))
            })
            .collect(),
    )
}

fn without_identity(arguments: &Map<String, Value>) -> Map<String, Value> {
    let mut rest = arguments.clone();
    for key in ["canvas", "run_id", "page"] {
        rest.remove(key);
    }
    rest
}

fn plan(call: Call, page: Option<String>, mutating: bool, output: Output) -> Plan {
    Plan {
        call,
        page,
        mutating,
        output,
    }
}

/// `arguments` already passed the top-level key allow-list. Nested values are
/// opaque here by design: the host validates them strictly before any mutation.
pub(super) fn route(tool: &str, arguments: &Map<String, Value>) -> Result<Plan, ServiceError> {
    let page = text(arguments, "page")?;
    let rest = without_identity(arguments);
    let tool_call = |name: &'static str, mutating: bool| {
        plan(
            Call::Tool {
                tool: name,
                args: Value::Object(rest.clone()),
            },
            page.clone(),
            mutating,
            Output::Value,
        )
    };
    Ok(match tool {
        "canvas_read" => tool_call("read_canvas_tree", false),
        "canvas_describe" => tool_call("describe_canvas_nodes", false),
        "canvas_query" => tool_call("query_canvas_nodes", false),
        // A host operation, not a curated tool: it reads the person's reported selection and edits nothing.
        "canvas_selection" => plan(
            Call::Op {
                op: "selection.read",
                args: Value::Object(Map::new()),
            },
            None,
            false,
            Output::Value,
        ),
        "canvas_get_jsx" => tool_call("get_jsx", false),
        "canvas_render_jsx" => tool_call("render", true),
        "canvas_create_frame" => tool_call("create_canvas_frame", true),
        "canvas_update" => tool_call("update_canvas_nodes", true),
        "canvas_set_text" => tool_call("set_text_style", true),
        "canvas_set_fill" => tool_call("set_paints", true),
        "canvas_structure" => tool_call("structure_canvas_nodes", true),
        "canvas_screenshot" => {
            let mut args = Map::new();
            let node_id = text(arguments, "id")?;
            let default_side = if node_id.is_some() { 1024 } else { 2048 };
            if let Some(id) = node_id {
                args.insert("nodeId".into(), Value::String(id));
            }
            if let Some(page) = &page {
                args.insert("pageId".into(), Value::String(page.clone()));
            }
            let max_side = arguments
                .get("max_side")
                .cloned()
                .unwrap_or(Value::from(default_side));
            args.insert("maxSide".into(), max_side);
            plan(
                Call::Op {
                    op: "screenshot",
                    args: Value::Object(args),
                },
                None,
                false,
                Output::Image,
            )
        }
        "canvas_export_code" => {
            let id = text(arguments, "id")?.ok_or_else(errors::invalid)?;
            let format = arguments
                .get("format")
                .cloned()
                .ok_or_else(errors::invalid)?;
            // Always files: an agent builds the design in a project, which cannot reference inlined bytes.
            let args = serde_json::json!({"nodeId": id, "format": format, "assets": "files"});
            plan(
                Call::Op {
                    op: "export.code",
                    args,
                },
                None,
                false,
                Output::Code,
            )
        }
        "canvas_set_layout" => {
            // Contracts 3.2: one batch of the nonempty copied calls, same outer id.
            let id = text(arguments, "id")?.ok_or_else(errors::invalid)?;
            let mut calls = Vec::new();
            for (field, name) in [("layout", "set_layout"), ("child", "set_layout_child")] {
                // Contracts 3.1/3.2: a present layout/child must be an object; never skip a wrong type.
                let fields = match arguments.get(field) {
                    None => continue,
                    Some(Value::Object(fields)) => fields,
                    Some(_) => return Err(errors::invalid()),
                };
                if fields.is_empty() {
                    continue;
                }
                let mut args = fields.clone();
                args.insert("id".into(), Value::String(id.clone()));
                calls.push((name, Value::Object(args)));
            }
            if calls.is_empty() {
                return Err(errors::invalid());
            }
            plan(Call::Batch(calls), page, true, Output::Value)
        }
        "canvas_variables" => variables(arguments, page)?,
        "canvas_tools" => tool_call("tool_catalog", false),
        "canvas_tool_schema" => tool_call("tool_schema", false),
        "canvas_call" | "canvas_apply" => named(arguments, page, tool == "canvas_apply")?,
        "canvas_timeline_read" => route_timeline::timeline_read(arguments)?,
        "canvas_timeline_edit" => route_timeline::timeline_edit(arguments)?,
        _ => return Err(errors::invalid()),
    })
}

#[path = "route_doors.rs"]
mod route_doors;
use route_doors::named;
#[path = "route_timeline.rs"]
mod route_timeline;
#[path = "route_variables.rs"]
mod route_variables;
pub(super) use route_variables::combine_variables;
use route_variables::variables;

#[cfg(test)]
#[path = "route_tests.rs"]
mod tests;
