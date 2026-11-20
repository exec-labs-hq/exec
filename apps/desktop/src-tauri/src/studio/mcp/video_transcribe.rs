//! `canvas_media_transcribe` argument parser and shared generation delegation (SL11).

use std::sync::Arc;

use exec_daemon::wire::WireToolContext;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::ToolOutput;
use serde_json::{json, Map, Value};

use super::args::check_write_allowed;
use crate::studio::{
    deadline::Deadline,
    generation::{begin_and_spawn, BeginInput, Capability, Start},
    host::errors as host_errors,
    mcp::{
        authority_call::Recheck,
        host_call::{open_canvas, verify_run, Failure},
    },
    state::StudioState,
    validation,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct TranscribeArgs {
    pub(super) node: Option<String>,
    pub(super) clip: Option<String>,
    pub(super) model: Option<String>,
    pub(super) language: Option<String>,
    pub(super) to_captions: Option<bool>,
}

fn opt_id(args: &Map<String, Value>, key: &str) -> Result<Option<String>, ServiceError> {
    match args.get(key) {
        None => Ok(None),
        Some(Value::String(s)) => {
            validation::id(s)?;
            Ok(Some(s.clone()))
        }
        Some(_) => Err(host_errors::invalid()),
    }
}

pub(super) fn parse_transcribe_args(
    args: &Map<String, Value>,
) -> Result<TranscribeArgs, ServiceError> {
    let node = opt_id(args, "node")?;
    let clip = opt_id(args, "clip")?;
    if node.is_some() == clip.is_some() {
        return Err(host_errors::invalid());
    }
    let model = match args.get("model") {
        None => None,
        Some(Value::String(s)) if !s.trim().is_empty() && s.len() <= 128 => Some(s.clone()),
        Some(_) => return Err(host_errors::invalid()),
    };
    let language = match args.get("language") {
        None => None,
        Some(Value::String(s))
            if !s.is_empty()
                && s.len() <= 32
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') =>
        {
            Some(s.clone())
        }
        Some(_) => return Err(host_errors::invalid()),
    };
    let to_captions = match args.get("to_captions") {
        None => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(_) => return Err(host_errors::invalid()),
    };
    Ok(TranscribeArgs {
        node,
        clip,
        model,
        language,
        to_captions,
    })
}

pub(super) fn wire_request_from(parsed: &TranscribeArgs) -> Value {
    let mut req = Map::new();
    req.insert("kind".into(), json!("transcribe"));
    if let Some(node) = &parsed.node {
        req.insert("node".into(), json!(node));
    }
    if let Some(clip) = &parsed.clip {
        req.insert("clip".into(), json!(clip));
    }
    if let Some(model) = &parsed.model {
        req.insert("model".into(), json!(model));
    }
    if let Some(language) = &parsed.language {
        req.insert("language".into(), json!(language));
    }
    if let Some(to_captions) = parsed.to_captions {
        req.insert("to_captions".into(), json!(to_captions));
    }
    Value::Object(req)
}

pub(super) async fn transcribe(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let parsed = parse_transcribe_args(args)?;
    let wire_request = wire_request_from(&parsed);
    let opened = open_canvas(state, session, context, args, deadline, epoch, slot).await?;
    check_write_allowed(opened.grant.read_only)?;
    let capability = match opened.authority.run_id.clone() {
        Some(run_id) => {
            verify_run(&opened.project, &run_id, &opened.authority)?;
            Capability::Run { run_id }
        }
        None => Capability::Person {
            client_id: opened.client_id.clone(),
        },
    };
    let lease = Arc::new(opened.lease);
    let checked = opened.recheck;
    let recheck: Recheck = Arc::new(move |deadline| {
        let lease = lease.clone();
        let checked = checked(deadline);
        Box::pin(async move {
            let _lease = lease;
            checked.await
        })
    });
    let reply = begin_and_spawn(
        state,
        BeginInput {
            project: opened.project,
            grant: opened.grant,
            capability,
            start: Start::Fresh(wire_request),
            recheck: Some(recheck),
            deadline,
        },
    )
    .await?;
    Ok(ToolOutput::from(json!({
        "generation": reply["generationId"],
    })))
}
