//! Bounded, authorized Loop report reads.

use std::path::Path;

use exec_domain::loops::report;
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::support::{session, store_error};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "exec_open_loop_run" => {
            let args: RunArgs = decode(payload)?;
            to_json(&open(services, context, args.run_id)?)
        }
        "exec_read_loop_run_report" => {
            let args: ReadArgs = decode(payload)?;
            to_json(&read(
                services,
                context,
                args.project_id,
                args.loop_id,
                args.run_id,
            )?)
        }
        other => Err(super::super::support::unsupported(other)),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
pub(super) enum ReportRead {
    Available { body: String, source: &'static str },
    NotPulled,
    NotWritten,
    TooLarge,
}

pub(super) fn open(
    services: &Services,
    context: &RequestContext,
    run_id: String,
) -> Result<exec_domain::store::loops::RunLocation, ServiceError> {
    let scope = session(&context.principal)?;
    super::support::guard_run(services, &scope, &run_id)?;
    services
        .store
        .loop_run_location(&scope.user_id, &run_id)
        .map_err(store_error)
}

pub(super) fn read(
    services: &Services,
    context: &RequestContext,
    project_id: String,
    loop_id: String,
    run_id: String,
) -> Result<ReportRead, ServiceError> {
    let scope = session(&context.principal)?;
    let relative = report::relative_path(&loop_id, &run_id);
    let sources = services
        .store
        .loop_report_sources(
            &scope.user_id,
            &scope.organization_id,
            &project_id,
            &loop_id,
            &run_id,
        )
        .map_err(store_error)?;
    let mut outcome = read_local(
        sources.worktree_path,
        sources.project_path.clone(),
        &relative,
    );

    if matches!(outcome, ReportRead::NotWritten) {
        if let (Some(project_path), Some(commit)) = (
            sources.project_path.as_deref(),
            sources.commit_sha.as_deref(),
        ) {
            if let Some(body) = services.runtime.block_on(report::read_committed(
                Path::new(project_path),
                commit,
                &relative,
            )) {
                outcome = ReportRead::Available {
                    body,
                    source: "branch",
                };
            }
        }
    }

    if matches!(outcome, ReportRead::NotWritten) && sources.project_path.is_some() {
        return Ok(ReportRead::NotPulled);
    }
    Ok(outcome)
}

fn read_local(
    worktree_path: Option<String>,
    project_path: Option<String>,
    relative: &str,
) -> ReportRead {
    let mut oversized = false;
    for (root, source) in [
        worktree_path.map(|path| (path, "workspace")),
        project_path.map(|path| (path, "project")),
    ]
    .into_iter()
    .flatten()
    {
        match report::read(Path::new(&root), relative) {
            Ok(body) => return ReportRead::Available { body, source },
            Err(error) if error.kind() == std::io::ErrorKind::InvalidData => oversized = true,
            Err(_) => continue,
        }
    }
    if oversized {
        ReportRead::TooLarge
    } else {
        ReportRead::NotWritten
    }
}

fn decode<T: for<'de> Deserialize<'de>>(payload: serde_json::Value) -> Result<T, ServiceError> {
    super::super::support::decode(payload)
}

fn to_json<T: Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    super::super::support::to_json(value)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RunArgs {
    run_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ReadArgs {
    project_id: String,
    loop_id: String,
    run_id: String,
}
