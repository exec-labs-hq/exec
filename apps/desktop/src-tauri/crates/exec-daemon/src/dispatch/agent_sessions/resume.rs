//! Resume-ticket and continuation-ticket admission.

use exec_domain::agent_sessions::{
    continuation,
    providers::{self, ResumeContract},
    resume,
    types::{
        session_error, AgentSessionContinueOutcome, AgentSessionReason, AgentSessionResumeOutcome,
    },
    ContinuationDestination,
};
use exec_domain::reliability::ServiceError;

use super::{catalog, ContinueArgs};
use crate::services::Services;

pub(super) fn session(
    services: &Services,
    user_id: &str,
    repository_id: String,
    session_id: String,
    requested_thread: Option<String>,
) -> Result<AgentSessionResumeOutcome, ServiceError> {
    let snapshot =
        catalog::snapshot_or_build(services, user_id, &repository_id, requested_thread.clone())?;
    let (active_snapshot, row) = resume::row_for_token(&snapshot, &session_id)
        .map(|row| (snapshot.clone(), row.clone()))
        .or_else(|_| {
            services
                .agent_sessions
                .catalog
                .find_row_for_user(user_id, &session_id)
                .ok_or_else(|| session_error(AgentSessionReason::CatalogChanged))
        })?;
    resume::ensure_resumable(&row)?;
    let home = catalog::home(services)?;
    let _source = resume::revalidate_source(&row, &resume::provider_roots(&home))?;
    resume::revalidate_database_session(&row, &home)?;
    let thread_id = destination_thread(
        services,
        user_id,
        &active_snapshot,
        row.thread_id.as_deref(),
        requested_thread.as_deref(),
    )?;
    let native_session_id = row
        .native_session_id
        .as_deref()
        .ok_or_else(|| session_error(AgentSessionReason::ResumeUnsupported))?;
    let adapter = providers::adapter(row.provider_id)
        .ok_or_else(|| session_error(AgentSessionReason::ResumeUnsupported))?;
    let (launch, agent_id, icon) = match adapter.resume() {
        ResumeContract::ManagedAdapter => (
            services
                .terminal_agents
                .resolve_managed_session_resume_launch(
                    &services.store,
                    user_id,
                    row.provider_id,
                    if row.provider_id == "pi" {
                        ""
                    } else {
                        resume::validated_session_id(native_session_id)?
                    },
                    row.source_path.as_deref(),
                )
                .map_err(|_| session_error(AgentSessionReason::DestinationUnavailable))?,
            format!("chat:{}", row.provider_id),
            row.provider_id.to_string(),
        ),
        ResumeContract::TerminalAgent { curated_agent_id } => (
            services
                .terminal_agents
                .resolve_resume_launch(
                    &services.store,
                    user_id,
                    curated_agent_id,
                    resume::validated_session_id(native_session_id)?,
                )
                .map_err(|_| session_error(AgentSessionReason::DestinationUnavailable))?,
            format!("terminal:curated:{curated_agent_id}"),
            curated_agent_id.to_string(),
        ),
    };
    let agent_name = launch.display_name.clone();
    let ticket = services.agent_sessions.tickets.issue(
        user_id,
        &thread_id,
        row.provider_id,
        native_session_id,
        launch,
    );
    Ok(AgentSessionResumeOutcome::Terminal {
        ticket_id: ticket.ticket_id.clone(),
        thread_id,
        title: row.title,
        agent_id,
        agent_name,
        icon,
    })
}

pub(super) fn continue_session(
    services: &Services,
    user_id: &str,
    args: ContinueArgs,
) -> Result<AgentSessionContinueOutcome, ServiceError> {
    let snapshot = catalog::snapshot_or_build(
        services,
        user_id,
        &args.repository_id,
        args.thread_id.clone(),
    )?;
    let row = resume::row_for_token(&snapshot, &args.session_id)
        .cloned()
        .or_else(|_| {
            services
                .agent_sessions
                .catalog
                .find_row_for_user(user_id, &args.session_id)
                .map(|(_, row)| row)
                .ok_or_else(|| session_error(AgentSessionReason::CatalogChanged))
        })?;
    let adapter = providers::adapter(row.provider_id)
        .ok_or_else(|| session_error(AgentSessionReason::SourceFormatChanged))?;
    let destination = continuation_destination(services, user_id, &args.destination_agent_id)?;
    let prompt = super::source_path::source_path(
        services,
        user_id,
        args.repository_id,
        args.session_id,
        args.thread_id,
    )?
    .continuation_prompt;
    let display_text = continuation::display_text(adapter.display_name(), &row.title);
    let ticket_id = services.agent_sessions.issue_continuation(
        user_id,
        destination.clone(),
        prompt,
        display_text.clone(),
    );
    match destination {
        ContinuationDestination::Managed(harness_id) => Ok(AgentSessionContinueOutcome::Managed {
            harness_id,
            ticket_id,
            display_text,
        }),
        ContinuationDestination::Terminal(agent_id) => {
            let launch = services
                .terminal_agents
                .resolve_launch(&services.store, user_id, &agent_id, None)
                .map_err(|_| session_error(AgentSessionReason::DestinationUnavailable))?;
            let icon = agent_id
                .strip_prefix("terminal:curated:")
                .unwrap_or("custom_terminal")
                .to_string();
            Ok(AgentSessionContinueOutcome::Terminal {
                agent_name: launch.display_name,
                icon,
                agent_id,
                ticket_id,
            })
        }
    }
}

fn destination_thread(
    services: &Services,
    user_id: &str,
    snapshot: &exec_domain::agent_sessions::catalog::Snapshot,
    row_thread: Option<&str>,
    requested_thread: Option<&str>,
) -> Result<String, ServiceError> {
    if snapshot.key.repository_id == "all" {
        let thread_id =
            row_thread.ok_or_else(|| session_error(AgentSessionReason::WorkingCopyUnavailable))?;
        return services
            .store
            .active_repository_thread(user_id, thread_id)
            .map_err(|_| ServiceError::internal())?
            .map(|thread| thread.id)
            .ok_or_else(|| session_error(AgentSessionReason::WorkingCopyUnavailable));
    }
    let threads = services
        .store
        .repository_threads(user_id, &snapshot.key.repository_id)
        .map_err(|_| ServiceError::internal())?;
    if threads.is_empty() {
        return Err(session_error(AgentSessionReason::WorkingCopyUnavailable));
    }
    for candidate in [row_thread, requested_thread].into_iter().flatten() {
        if threads.iter().any(|thread| thread.id == candidate) {
            return Ok(candidate.to_string());
        }
    }
    Ok(threads[0].id.clone())
}

fn continuation_destination(
    services: &Services,
    user_id: &str,
    destination_agent_id: &str,
) -> Result<ContinuationDestination, ServiceError> {
    if let Some(agent_id) = destination_agent_id.strip_prefix("terminal:") {
        // Accept the legacy short curated ID and current qualified catalog IDs.
        let qualified = if agent_id.starts_with("curated:") || agent_id.starts_with("custom:") {
            destination_agent_id.to_string()
        } else {
            format!("terminal:curated:{agent_id}")
        };
        services
            .terminal_agents
            .resolve_launch(&services.store, user_id, &qualified, None)
            .map_err(|_| session_error(AgentSessionReason::DestinationUnavailable))?;
        return Ok(ContinuationDestination::Terminal(qualified));
    }
    let harness_id = destination_agent_id
        .strip_prefix("chat:")
        .unwrap_or(destination_agent_id);
    let well_formed = !harness_id.is_empty()
        && harness_id.len() <= 64
        && harness_id.chars().all(|character| {
            character.is_ascii_lowercase() || character.is_ascii_digit() || character == '_'
        });
    if !well_formed {
        return Err(session_error(AgentSessionReason::DestinationUnavailable));
    }
    let disabled = services
        .store
        .enabled_harness_ids(user_id)
        .map(|enabled| enabled.contains(&format!("!{harness_id}")))
        .unwrap_or(false);
    (!disabled)
        .then(|| ContinuationDestination::Managed(harness_id.to_string()))
        .ok_or_else(|| session_error(AgentSessionReason::DestinationUnavailable))
}
