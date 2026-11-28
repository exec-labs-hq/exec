use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ToolImage, ToolOutput};
use serde_json::{json, Map, Value};

use crate::studio::host::errors as host_errors;
use crate::studio::mcp::identity::Authority;
use crate::studio::mcp::route::{Call, Output, Plan};

use crate::studio::state::Project;
const TEXT_CAP: usize = 256 * 1024;

/// Pure host envelope. Host strict schemas (host/src/protocol.ts): `tool.call`/`tool.batch` carry
/// {projectId,tool|calls,args,actor,runId?,pageId?}; `screenshot`/`export.code` carry only their own fields.
pub(in crate::studio::mcp) fn envelope(
    plan: &Plan,
    project_id: &str,
    authority: &Authority,
) -> (&'static str, Value) {
    let mut common = Map::new();
    common.insert("projectId".into(), json!(project_id));
    common.insert("actor".into(), json!(authority.actor));
    if let (true, Some(run)) = (plan.mutating, &authority.run_id) {
        common.insert("runId".into(), json!(run));
    }
    if let Some(page) = &plan.page {
        common.insert("pageId".into(), json!(page));
    }
    match &plan.call {
        Call::Tool { tool, args } => {
            common.insert("tool".into(), json!(tool));
            common.insert("args".into(), args.clone());
            ("tool.call", Value::Object(common))
        }
        Call::Named { tool, args } => {
            common.insert("tool".into(), json!(tool));
            common.insert("args".into(), args.clone());
            common.insert(
                "expect".into(),
                json!(if plan.mutating { "write" } else { "read" }),
            );
            ("tool.call", Value::Object(common))
        }
        Call::Batch(calls) => {
            let calls: Vec<Value> = calls
                .iter()
                .map(|(tool, args)| json!({"tool": tool, "args": args}))
                .collect();
            common.insert("calls".into(), Value::Array(calls));
            ("tool.batch", Value::Object(common))
        }
        Call::Op { op, args } => {
            let mut fields = args.as_object().cloned().unwrap_or_default();
            fields.insert("projectId".into(), json!(project_id));
            (op, Value::Object(fields))
        }
    }
}

/// Output shaping only; caps mirror contracts 3 (PNG 480 KiB / 640 KiB base64, text 256 KiB).
pub(in crate::studio::mcp) fn shape(plan: &Plan, value: Value) -> Result<ToolOutput, ServiceError> {
    let output = match plan.output {
        Output::Image => {
            let png = value
                .get("png")
                .and_then(Value::as_str)
                .ok_or_else(host_errors::unavailable)?;
            let padding = png
                .bytes()
                .rev()
                .take(2)
                .filter(|byte| *byte == b'=')
                .count();
            let decoded = (png.len() / 4 * 3).saturating_sub(padding);
            if png.len() > 640 * 1024 || decoded > 480 * 1024 {
                return Err(host_errors::too_large());
            }
            let mut meta = json!({"width": value.get("width"), "height": value.get("height")});
            if let Some(revision) = value
                .get("revision")
                .and_then(Value::as_str)
                .filter(|revision| (1..=128).contains(&revision.len()))
            {
                meta["revision"] = json!(revision);
            }
            ToolOutput {
                value: meta,
                image: Some(ToolImage {
                    mime_type: "image/png".into(),
                    data: png.to_owned(),
                }),
            }
        }
        Output::Code => {
            let code = value
                .get("code")
                .and_then(Value::as_str)
                .ok_or_else(host_errors::unavailable)?;
            let assets = value
                .get("assets")
                .and_then(Value::as_array)
                .filter(|list| list.iter().all(Value::is_string))
                .ok_or_else(host_errors::unavailable)?;
            ToolOutput::from(json!({"code": code, "assets": assets}))
        }
        Output::Variables => {
            let list = value
                .get("results")
                .and_then(Value::as_array)
                .ok_or_else(host_errors::unavailable)?;
            ToolOutput::from(crate::studio::mcp::route::combine_variables(list)?)
        }
        // get_jsx keeps {id,name,jsx,truncated?,totalLength?} untouched: stripping `truncated` would
        // present a 12,000-character prefix as the whole document.
        Output::Value => ToolOutput::from(value),
    };
    if serde_json::to_vec(&output.value).map_or(true, |bytes| bytes.len() > TEXT_CAP) {
        return Err(host_errors::too_large());
    }
    Ok(output)
}

pub(in crate::studio::mcp) fn bind_run_authority(
    plan: &Plan,
    (operation, mut args): (&'static str, Value),
    authority: &Authority,
) -> (&'static str, Value) {
    let requires_run = matches!(&plan.call, Call::Named { tool, .. } if tool == "read_drawing")
        || operation == "screenshot"
            && (args.get("nodeIds").is_some() || args.get("region").is_some());
    if requires_run {
        if let Some(run) = &authority.run_id {
            args["runId"] = json!(run);
            args["actor"] = json!(authority.actor);
        }
    }
    (operation, args)
}

pub(in crate::studio::mcp) fn verify_run(
    project: &Arc<Project>,
    run: &str,
    authority: &Authority,
) -> Result<(), ServiceError> {
    let runs = project
        .runs
        .lock()
        .map_err(|_| host_errors::unavailable())?;
    let binding = runs.get(run).ok_or_else(host_errors::invalid)?;
    if binding.project_id != project.id
        || binding.thread_id != project.grant.thread_id
        || binding.actor != authority.actor
        || binding.local_epoch != project.grant.local_epoch
        || binding.account_epoch != authority.account_epoch
        || binding.phase != "running"
    {
        return Err(host_errors::invalid());
    }
    Ok(())
}

pub(super) fn text(args: &Map<String, Value>, key: &str) -> Result<Option<String>, ServiceError> {
    match args.get(key) {
        None => Ok(None),
        Some(Value::String(value))
            if !value.is_empty() && value.len() <= crate::studio::mcp::route::HOST_ID_MAX =>
        {
            Ok(Some(value.clone()))
        }
        Some(_) => Err(host_errors::invalid()),
    }
}
