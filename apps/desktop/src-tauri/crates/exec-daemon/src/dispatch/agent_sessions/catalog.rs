//! Snapshot construction for agent-session catalog operations.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_domain::agent_sessions::{
    catalog::{self, ExecConversationRow, RefreshContext, Snapshot, SnapshotKey, ThreadRef},
    integrations, providers, repository_match,
    types::{
        session_error, AgentExperience, AgentSessionCatalogPage, AgentSessionReason,
        RepositoryIdentity, MAX_ROWS_PER_SNAPSHOT,
    },
};
use exec_domain::reliability::ServiceError;

use crate::services::Services;

pub(super) fn page(
    services: &Services,
    user_id: &str,
    repository_id: String,
    cursor: Option<String>,
    limit: Option<usize>,
) -> Result<AgentSessionCatalogPage, ServiceError> {
    let key = key(user_id, &repository_id);
    match services.agent_sessions.catalog.snapshot(&key) {
        Some(snapshot) if snapshot.matches_enabled_integrations(&enabled(services, user_id)?) => {
            Ok(catalog::page(&snapshot, cursor.as_deref(), limit))
        }
        Some(_) => Ok(catalog::changed_page(&repository_id)),
        None => Ok(catalog::uninitialized_page(&repository_id)),
    }
}

pub(super) fn refresh(
    services: &Services,
    user_id: &str,
    repository_id: String,
    thread_id: Option<String>,
    limit: Option<usize>,
) -> Result<AgentSessionCatalogPage, ServiceError> {
    let snapshot = services.agent_sessions.catalog.refresh(context(
        services,
        user_id,
        &repository_id,
        thread_id,
        enabled(services, user_id)?,
    )?);
    Ok(catalog::page(&snapshot, None, limit))
}

pub(super) fn snapshot_or_build(
    services: &Services,
    user_id: &str,
    repository_id: &str,
    active_thread_id: Option<String>,
) -> Result<Arc<Snapshot>, ServiceError> {
    let enabled_integrations = enabled(services, user_id)?;
    if let Some(snapshot) = services
        .agent_sessions
        .catalog
        .snapshot(&key(user_id, repository_id))
    {
        if snapshot.matches_enabled_integrations(&enabled_integrations) {
            return Ok(snapshot);
        }
    }
    Ok(services.agent_sessions.catalog.refresh(context(
        services,
        user_id,
        repository_id,
        active_thread_id,
        enabled_integrations,
    )?))
}

pub(super) fn home(services: &Services) -> Result<PathBuf, ServiceError> {
    services
        .visible_roots
        .root
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| session_error(AgentSessionReason::SourceUnavailable))
}

fn context(
    services: &Services,
    user_id: &str,
    repository_id: &str,
    active_thread_id: Option<String>,
    enabled_integrations: Vec<integrations::EnabledIntegration>,
) -> Result<RefreshContext, ServiceError> {
    let (identity, threads, conversations, conversations_truncated) =
        repository_scope(services, user_id, repository_id)?;
    Ok(RefreshContext {
        key: key(user_id, repository_id),
        identity,
        home: home(services)?,
        launchable_terminal_agents: services
            .terminal_agents
            .launchable_curated_ids(&services.store, user_id),
        launchable_managed_resume_providers: managed_resume_providers(
            services,
            user_id,
            &enabled_integrations,
        ),
        enabled_integrations,
        active_thread_id: (repository_id != "all")
            .then_some(active_thread_id)
            .flatten(),
        threads,
        conversations,
        conversations_truncated,
    })
}

fn repository_scope(
    services: &Services,
    user_id: &str,
    repository_id: &str,
) -> Result<
    (
        RepositoryIdentity,
        Vec<ThreadRef>,
        Vec<ExecConversationRow>,
        bool,
    ),
    ServiceError,
> {
    if repository_id == "all" {
        let workspace = services
            .store
            .load_workspace(user_id)
            .map_err(|_| ServiceError::internal())?;
        let (conversations, truncated) = services
            .store
            .all_agent_session_conversations(user_id, MAX_ROWS_PER_SNAPSHOT as i64)
            .map_err(|_| ServiceError::internal())?;
        return Ok((
            RepositoryIdentity {
                device: 0,
                inode: 0,
            },
            to_threads(workspace.threads),
            to_conversations(conversations),
            truncated,
        ));
    }
    let repository = services
        .store
        .observation_repository(user_id, repository_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(|| session_error(AgentSessionReason::RepositoryUnavailable))?;
    let identity = repository_match::resolve_identity(Path::new(&repository.path))
        .ok_or_else(|| session_error(AgentSessionReason::RepositoryUnavailable))?;
    let threads = services
        .store
        .repository_threads(user_id, repository_id)
        .map_err(|_| ServiceError::internal())?;
    let (conversations, truncated) = services
        .store
        .agent_session_conversations(user_id, repository_id, MAX_ROWS_PER_SNAPSHOT as i64)
        .map_err(|_| ServiceError::internal())?;
    Ok((
        identity,
        to_threads(threads),
        to_conversations(conversations),
        truncated,
    ))
}

fn enabled(
    services: &Services,
    user_id: &str,
) -> Result<Vec<integrations::EnabledIntegration>, ServiceError> {
    let installed = services
        .terminal_agents
        .installed_curated_ids(&services.store, user_id);
    integrations::resolve_enabled(&services.store, user_id, &installed)
        .map_err(|_| ServiceError::internal())
}

fn managed_resume_providers(
    services: &Services,
    user_id: &str,
    enabled_integrations: &[integrations::EnabledIntegration],
) -> Vec<String> {
    providers::adapters()
        .iter()
        .filter(|adapter| adapter.experience() == AgentExperience::Managed)
        .filter(|adapter| {
            enabled_integrations
                .iter()
                .any(|integration| integration.id == adapter.provider_id())
        })
        .filter(|adapter| {
            services
                .terminal_agents
                .managed_session_resume_is_launchable(
                    &services.store,
                    user_id,
                    adapter.provider_id(),
                )
        })
        .map(|adapter| adapter.provider_id().to_string())
        .collect()
}

fn key(user_id: &str, repository_id: &str) -> SnapshotKey {
    SnapshotKey {
        user_id: user_id.to_string(),
        repository_id: repository_id.to_string(),
    }
}

fn to_threads(rows: Vec<exec_domain::store::Thread>) -> Vec<ThreadRef> {
    rows.into_iter()
        .map(|thread| ThreadRef {
            thread_id: thread.id,
            worktree_path: PathBuf::from(thread.worktree_path),
        })
        .collect()
}

fn to_conversations(
    rows: Vec<exec_domain::store::conversations::AgentSessionConversationRow>,
) -> Vec<ExecConversationRow> {
    rows.into_iter()
        .map(|row| ExecConversationRow {
            conversation_id: row.conversation_id,
            thread_id: row.thread_id,
            title: row.title,
            harness_id: row.harness_id,
            native_session_id: row.native_session_id,
            updated_at: row.updated_at,
        })
        .collect()
}
