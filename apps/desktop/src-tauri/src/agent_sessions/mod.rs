//! Agent sessions: the right-rail history of work in this repository.
//!
//! Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
//! Decision: `planning/decisions/2026-09-07-filesystem-authoritative-agent-sessions.md`.
//!
//! ## What this module owns
//!
//! - A read-only projection of the session files coding agents keep for
//!   themselves, merged with the conversations Exec keeps for itself.
//! - The bounded, incremental scan that builds it.
//! - The revalidation every resume and continue passes through.
//! - The opaque tokens the renderer holds instead of paths.
//!
//! ## What it deliberately does not own
//!
//! No durable catalog of provider sessions. Provider files are authoritative
//! and Exec projects them into process memory, so a session deleted by its own
//! tool disappears on the next refresh with no reconciliation job, no stale
//! rows, and no schema to migrate when a vendor changes its format.
//!
//! The one durable fact Exec keeps is the one it already kept: which native
//! session a conversation Exec owns is bound to. That is a binding on a row
//! Exec wrote, not a mirror of somebody else's data, and it is what lets the
//! two halves of this list join into one row per unit of work.
//!
//! ## The trust boundary
//!
//! The renderer sends an opaque token, a repository id, and an agent id from a
//! catalog this process compiled. It never sends, and never receives, a
//! transcript path, a provider directory, a native session id, a program, an
//! argument, an environment, or a working directory. Everything a process needs
//! is resolved here, at the moment of the action, from data this process owns.
//!
//! ## Threading
//!
//! Every command validates the window and the user on the calling thread and
//! then hands all of its work to a blocking worker. Nothing here reads a
//! directory, parses JSON, or touches SQLite on the UI main thread.

pub mod catalog;
mod continuation;
mod index;
mod integrations;
mod providers;
mod repository_match;
mod resume;
pub mod types;
pub(crate) mod usage;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::auth::AuthService;
use crate::reliability::ServiceError;
use crate::store::Store;
use crate::terminal_agents::{curated_agent, TerminalAgentService};

use catalog::{
    changed_page, page, uninitialized_page, AgentSessionCatalog, ExecConversationRow,
    RefreshContext, Snapshot, SnapshotKey, ThreadRef,
};
use providers::ResumeContract;
use resume::TicketBook;
use types::{
    session_error, AgentExperience, AgentSessionCatalogPage, AgentSessionContinueOutcome,
    AgentSessionReason, AgentSessionResumeOutcome, MAX_ROWS_PER_SNAPSHOT,
};

pub use usage::CodingHarnessUsageReport;

/// One composed continuation, held natively until it is delivered.
///
/// The handover never crosses to the renderer. An earlier version returned it
/// so the renderer could pass it to the send path, which put the text into the
/// least-trusted layer for no benefit: JavaScript had nothing to do with it
/// except hand it straight back. The renderer carries a ticket instead, and the
/// delivering command - `harness_session_send` for a Managed destination,
/// `pty_write_agent_prompt` for a Terminal one - redeems it natively.
///
/// Single use, unlike a resume ticket. Delivering the same continuation twice
/// would send one handover as two messages.
pub struct ContinuationTicket {
    ticket_id: String,
    user_id: String,
    /// The agent this handover was composed for.
    ///
    /// Checked at delivery. A handover names a specific prior session, and
    /// redirecting it to an agent the person did not choose would hand that
    /// session to a vendor they never picked.
    pub destination: ContinuationDestination,
    pub prompt: String,
    pub display_text: String,
}

/// Where a continuation is being delivered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContinuationDestination {
    /// A Harness Host chat agent, by harness id.
    Managed(String),
    /// A curated Terminal agent, by catalog id.
    Terminal(String),
}

/// Everything the feature holds between calls. Tauri managed state.
pub struct AgentSessionService {
    catalog: Arc<AgentSessionCatalog>,
    tickets: TicketBook,
    leases: resume::SessionLeases,
    continuations: Mutex<Vec<ContinuationTicket>>,
}

impl AgentSessionService {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            catalog: AgentSessionCatalog::new(),
            tickets: TicketBook::new(),
            leases: resume::SessionLeases::new(),
            continuations: Mutex::new(Vec::new()),
        })
    }

    /// Redeem a Terminal resume ticket into a launch. Called by `pty.rs`.
    ///
    /// A ticket is the deduplication mechanism as well as the launch: issuing
    /// is keyed by `(thread, provider, native session)`, so a second Resume of
    /// the same session returns the same ticket id, and the renderer focuses
    /// the tab already holding it instead of starting a second copy.
    pub fn redeem_ticket(
        &self,
        user_id: &str,
        ticket_id: &str,
    ) -> Option<Arc<resume::ResumeTicket>> {
        self.tickets.redeem(user_id, ticket_id)
    }

    /// Claim the one live terminal allowed to hold one provider session.
    ///
    /// `is_live` is asked of the PTY manager, so a holder that died without
    /// releasing does not block the session forever.
    pub fn claim_terminal_session(
        &self,
        ticket: &resume::ResumeTicket,
        holder: &str,
        is_live: &dyn Fn(&str) -> bool,
    ) -> Result<(), String> {
        self.leases.claim(
            &ticket.user_id,
            ticket.provider_id,
            &ticket.native_session_id,
            holder,
            is_live,
        )
    }

    /// Release whatever session one terminal held.
    pub fn release_terminal_session(&self, holder: &str) {
        self.leases.release(holder);
    }

    /// Take one composed continuation for delivery. Single use.
    pub fn take_continuation(&self, user_id: &str, ticket_id: &str) -> Option<ContinuationTicket> {
        if ticket_id.len() > 64 {
            return None;
        }
        let mut continuations = self
            .continuations
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let index = continuations
            .iter()
            .position(|ticket| ticket.ticket_id == ticket_id && ticket.user_id == user_id)?;
        Some(continuations.remove(index))
    }

    fn issue_continuation(
        &self,
        user_id: &str,
        destination: ContinuationDestination,
        prompt: String,
        display_text: String,
    ) -> String {
        let ticket_id = format!("ac_{}", uuid::Uuid::new_v4().simple());
        let mut continuations = self
            .continuations
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        // Bounded, and dropped oldest first. A handover nobody delivered is
        // held in memory, so this must not accumulate.
        while continuations.len() >= MAX_PENDING_CONTINUATIONS {
            continuations.remove(0);
        }
        continuations.push(ContinuationTicket {
            ticket_id: ticket_id.clone(),
            user_id: user_id.to_string(),
            destination,
            prompt,
            display_text,
        });
        ticket_id
    }

    /// Drop everything belonging to one account.
    ///
    /// Called when the signed-in user changes. Snapshots hold row metadata and
    /// private source paths, tickets hold resolved command lines, and pending
    /// continuations hold handover text. None of that may outlive the session
    /// that authorized it.
    pub fn forget_user(&self, user_id: &str) {
        self.catalog.forget_user(user_id);
        self.tickets.forget_user(user_id);
        self.leases.forget_user(user_id);
        if let Ok(mut continuations) = self.continuations.lock() {
            continuations.retain(|ticket| ticket.user_id != user_id);
        }
    }
}

/// Composed continuations awaiting delivery.
const MAX_PENDING_CONTINUATIONS: usize = 8;

// ---------------------------------------------------------------------------
// Call context
// ---------------------------------------------------------------------------

struct CallContext {
    user_id: String,
    /// Resolved once per call, on the calling thread, from the platform rather
    /// than from anything the renderer sent. Every provider root hangs off it.
    home: PathBuf,
    store: Arc<Store>,
    agents: Arc<TerminalAgentService>,
    service: Arc<AgentSessionService>,
}

impl CallContext {
    /// The Settings-enabled integration scope for this call, with curated
    /// discovery already applied so uninstalled default-on agents are excluded.
    fn enabled_integrations(&self) -> Result<Vec<integrations::EnabledIntegration>, ServiceError> {
        let installed_curated = self
            .agents
            .installed_curated_ids(&self.store, &self.user_id);
        integrations::resolve_enabled(&self.store, &self.user_id, &installed_curated)
            .map_err(|_| ServiceError::internal())
    }
}

fn call_context(
    app: &AppHandle,
    window: &WebviewWindow,
    auth: &AuthService,
    store: &Arc<Store>,
    agents: &Arc<TerminalAgentService>,
    service: &Arc<AgentSessionService>,
) -> Result<CallContext, ServiceError> {
    // Session history is Console-window surface area. Refusing other windows
    // keeps an overlay or a future embedded view from reaching it.
    if window.label() != "console" {
        return Err(session_error(AgentSessionReason::Internal));
    }
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| session_error(AgentSessionReason::Internal))?;
    let home = app
        .path()
        .home_dir()
        .map_err(|_| session_error(AgentSessionReason::SourceUnavailable))?;
    Ok(CallContext {
        user_id,
        home,
        store: store.clone(),
        agents: agents.clone(),
        service: service.clone(),
    })
}

async fn on_worker<T, F>(work: F) -> Result<T, ServiceError>
where
    F: FnOnce() -> Result<T, ServiceError> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| ServiceError::internal())?
}

/// Gather everything a refresh needs from the store.
///
/// **Blocking.** The repository is resolved through the authenticated user, so
/// a renderer cannot name a repository somebody else owns.
fn scope(context: &CallContext, repository_id: &str) -> SnapshotKey {
    SnapshotKey {
        user_id: context.user_id.clone(),
        repository_id: repository_id.to_string(),
    }
}

fn refresh_context(
    context: &CallContext,
    repository_id: &str,
    active_thread_id: Option<String>,
) -> Result<RefreshContext, ServiceError> {
    let enabled_integrations = context.enabled_integrations()?;
    refresh_context_for_integrations(
        context,
        repository_id,
        active_thread_id,
        enabled_integrations,
    )
}

fn refresh_context_for_integrations(
    context: &CallContext,
    repository_id: &str,
    active_thread_id: Option<String>,
    enabled_integrations: Vec<integrations::EnabledIntegration>,
) -> Result<RefreshContext, ServiceError> {
    let launchable_terminal_agents = context
        .agents
        .launchable_curated_ids(&context.store, &context.user_id);
    let launchable_managed_resume_providers = providers::adapters()
        .iter()
        .filter(|adapter| {
            adapter.experience() == AgentExperience::Managed
                && enabled_integrations
                    .iter()
                    .any(|integration| integration.id == adapter.provider_id())
                && context.agents.managed_session_resume_is_launchable(
                    &context.store,
                    &context.user_id,
                    adapter.provider_id(),
                )
        })
        .map(|adapter| adapter.provider_id().to_string())
        .collect();
    if repository_id == "all" {
        let workspace = context
            .store
            .load_workspace(&context.user_id)
            .map_err(|_| ServiceError::internal())?;
        let threads = workspace
            .threads
            .into_iter()
            .map(|thread| ThreadRef {
                thread_id: thread.id,
                worktree_path: PathBuf::from(thread.worktree_path),
            })
            .collect();
        let (stored_conversations, conversations_truncated) = context
            .store
            .all_agent_session_conversations(&context.user_id, MAX_ROWS_PER_SNAPSHOT as i64)
            .map_err(|_| ServiceError::internal())?;
        let conversations = stored_conversations
            .into_iter()
            .map(|row| ExecConversationRow {
                conversation_id: row.conversation_id,
                thread_id: row.thread_id,
                title: row.title,
                harness_id: row.harness_id,
                native_session_id: row.native_session_id,
                updated_at: row.updated_at,
            })
            .collect();
        return Ok(RefreshContext {
            key: scope(context, repository_id),
            identity: types::RepositoryIdentity {
                device: 0,
                inode: 0,
            },
            home: context.home.clone(),
            enabled_integrations,
            active_thread_id: None,
            threads,
            conversations,
            conversations_truncated,
            launchable_terminal_agents,
            launchable_managed_resume_providers,
        });
    }

    let repository = context
        .store
        .observation_repository(&context.user_id, repository_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(|| session_error(AgentSessionReason::RepositoryUnavailable))?;

    let identity = repository_match::resolve_identity(std::path::Path::new(&repository.path))
        .ok_or_else(|| session_error(AgentSessionReason::RepositoryUnavailable))?;

    let threads = context
        .store
        .repository_threads(&context.user_id, repository_id)
        .map_err(|_| ServiceError::internal())?
        .into_iter()
        .map(|thread| ThreadRef {
            thread_id: thread.id,
            worktree_path: PathBuf::from(thread.worktree_path),
        })
        .collect();

    let (stored_conversations, conversations_truncated) = context
        .store
        .agent_session_conversations(
            &context.user_id,
            repository_id,
            MAX_ROWS_PER_SNAPSHOT as i64,
        )
        .map_err(|_| ServiceError::internal())?;
    let conversations = stored_conversations
        .into_iter()
        .map(|row| ExecConversationRow {
            conversation_id: row.conversation_id,
            thread_id: row.thread_id,
            title: row.title,
            harness_id: row.harness_id,
            native_session_id: row.native_session_id,
            updated_at: row.updated_at,
        })
        .collect();

    Ok(RefreshContext {
        key: scope(context, repository_id),
        identity,
        home: context.home.clone(),
        enabled_integrations,
        active_thread_id,
        threads,
        conversations,
        conversations_truncated,
        launchable_terminal_agents,
        launchable_managed_resume_providers,
    })
}

/// The snapshot for a repository, refreshing only if there is none yet.
fn snapshot_or_build(
    context: &CallContext,
    repository_id: &str,
    active_thread_id: Option<String>,
) -> Result<Arc<Snapshot>, ServiceError> {
    let enabled_integrations = context.enabled_integrations()?;
    if let Some(snapshot) = context
        .service
        .catalog
        .snapshot(&scope(context, repository_id))
    {
        if snapshot.matches_enabled_integrations(&enabled_integrations) {
            return Ok(snapshot);
        }
    }
    let refresh = refresh_context_for_integrations(
        context,
        repository_id,
        active_thread_id,
        enabled_integrations,
    )?;
    Ok(context.service.catalog.refresh(refresh))
}

/// Where a resumed session reopens.
///
/// A current-project session uses the stable, same-family preference order:
///
/// 1. The worktree the session ran in, when Exec still owns it.
/// 2. The active worktree the person asked from, when it is in this repo.
/// 3. The most recently active worktree in this repository.
///
/// All Projects is deliberately stricter: its row must already be bound to one
/// exact active thread. It never falls back across project boundaries.
fn resolve_resume_thread(
    context: &CallContext,
    repository_id: &str,
    row_thread: Option<&str>,
    requested_thread: Option<&str>,
) -> Result<String, ServiceError> {
    if repository_id == "all" {
        let Some(thread_id) = row_thread else {
            return Err(session_error(AgentSessionReason::WorkingCopyUnavailable));
        };
        return context
            .store
            .active_repository_thread(&context.user_id, thread_id)
            .map_err(|_| ServiceError::internal())?
            .map(|thread| thread.id)
            .ok_or_else(|| session_error(AgentSessionReason::WorkingCopyUnavailable));
    }
    let threads = context
        .store
        .repository_threads(&context.user_id, repository_id)
        .map_err(|_| ServiceError::internal())?;
    if threads.is_empty() {
        return Err(session_error(AgentSessionReason::WorkingCopyUnavailable));
    }
    if let Some(wanted) = row_thread {
        if threads.iter().any(|thread| thread.id == wanted) {
            return Ok(wanted.to_string());
        }
    }
    if let Some(wanted) = requested_thread {
        if threads.iter().any(|thread| thread.id == wanted) {
            return Ok(wanted.to_string());
        }
    }
    Ok(threads[0].id.clone())
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

// Tauri command arguments are deserialized independently at this IPC boundary,
// so the parameter count is the command's contract rather than a signature that
// wants refactoring. `pty.rs` carries the same allowance for the same reason.
#[allow(clippy::too_many_arguments)]
/// One page of the current snapshot, without ever starting a scan.
///
/// A first call for a repository returns `uninitialized`, which is what tells
/// the surface to show its loading state and ask for a refresh. Serving pages
/// without rebuilding is deliberate: cursors are bound to a snapshot
/// generation, so a scan triggered by a page request would invalidate the
/// cursor of somebody who is mid-scroll and bounce them back to the top.
#[tauri::command(rename_all = "snake_case")]
pub async fn agent_session_catalog_page(
    app: AppHandle,
    window: WebviewWindow,
    repository_id: String,
    cursor: Option<String>,
    limit: Option<usize>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
    service: State<'_, Arc<AgentSessionService>>,
) -> Result<AgentSessionCatalogPage, ServiceError> {
    let context = call_context(&app, &window, &auth, &store, &agents, &service)?;
    on_worker(move || {
        match context
            .service
            .catalog
            .snapshot(&scope(&context, &repository_id))
        {
            Some(snapshot) => {
                let enabled_integrations = context.enabled_integrations()?;
                if snapshot.matches_enabled_integrations(&enabled_integrations) {
                    Ok(page(&snapshot, cursor.as_deref(), limit))
                } else {
                    Ok(changed_page(&repository_id))
                }
            }
            None => Ok(uninitialized_page(&repository_id)),
        }
    })
    .await
}

#[allow(clippy::too_many_arguments)]
/// Rebuild one repository's snapshot and return its first page.
///
/// Single-flight per repository: a second caller waits for the refresh already
/// running and then reads what it published, rather than walking the same
/// directories again beside it.
#[tauri::command(rename_all = "snake_case")]
pub async fn agent_session_catalog_refresh(
    app: AppHandle,
    window: WebviewWindow,
    repository_id: String,
    thread_id: Option<String>,
    limit: Option<usize>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
    service: State<'_, Arc<AgentSessionService>>,
) -> Result<AgentSessionCatalogPage, ServiceError> {
    let context = call_context(&app, &window, &auth, &store, &agents, &service)?;
    on_worker(move || {
        let refresh = refresh_context(&context, &repository_id, thread_id)?;
        let snapshot = context.service.catalog.refresh(refresh);
        Ok(page(&snapshot, None, limit))
    })
    .await
}

/// Read the local, numeric usage projection for the caller's repositories.
///
/// The renderer may narrow this to an owned repository id, but never supplies
/// a filesystem path, provider root, or session identifier.  Parsing and Git
/// identity resolution happen on the blocking worker; the command returns no
/// transcript data or raw provider errors.
#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub async fn coding_harness_usage_report(
    app: AppHandle,
    window: WebviewWindow,
    repository_id: Option<String>,
    lookback_days: Option<u16>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
    service: State<'_, Arc<usage::CodingHarnessUsageService>>,
) -> Result<CodingHarnessUsageReport, ServiceError> {
    if window.label() != "console" {
        return Err(session_error(AgentSessionReason::Internal));
    }
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| session_error(AgentSessionReason::Internal))?;
    let home = app
        .path()
        .home_dir()
        .map_err(|_| session_error(AgentSessionReason::SourceUnavailable))?;
    let lookback_days = lookback_days.unwrap_or(7);
    if !usage::valid_lookback_days(lookback_days) {
        return Err(session_error(AgentSessionReason::Internal));
    }
    let store = store.inner().clone();
    let agents = agents.inner().clone();
    let service = service.inner().clone();
    on_worker(move || {
        let installed_curated = agents.installed_curated_ids(&store, &user_id);
        let enabled_integrations =
            integrations::resolve_enabled(&store, &user_id, &installed_curated)
                .map_err(|_| ServiceError::internal())?;
        let (repositories, scope) = match repository_id {
            Some(repository_id) => (
                vec![store
                    .observation_repository(&user_id, &repository_id)
                    .map_err(|_| ServiceError::internal())?
                    .ok_or_else(|| session_error(AgentSessionReason::RepositoryUnavailable))?],
                usage::UsageProjectionScope::CurrentProject,
            ),
            None => (
                store
                    .observation_repositories(&user_id)
                    .map_err(|_| ServiceError::internal())?,
                usage::UsageProjectionScope::AllProjects,
            ),
        };
        Ok(service.report(
            &home,
            &user_id,
            repositories,
            enabled_integrations,
            lookback_days,
            scope,
        ))
    })
    .await
}

#[allow(clippy::too_many_arguments)]
/// Reopen one session, in the experience that owns it.
///
/// Order of operations, and none of it is negotiable: resolve the token in the
/// current snapshot, confirm the row is resumable at all, prove the source file
/// is still the file the row was built from, then act.
#[tauri::command(rename_all = "snake_case")]
pub async fn agent_session_resume(
    app: AppHandle,
    window: WebviewWindow,
    repository_id: String,
    session_id: String,
    thread_id: Option<String>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
    service: State<'_, Arc<AgentSessionService>>,
) -> Result<AgentSessionResumeOutcome, ServiceError> {
    let context = call_context(&app, &window, &auth, &store, &agents, &service)?;
    on_worker(move || {
        let requested_thread = thread_id.clone();
        let snapshot = snapshot_or_build(&context, &repository_id, thread_id)?;
        let (active_snapshot, row) = match resume::row_for_token(&snapshot, &session_id) {
            Ok(r) => (snapshot.clone(), r.clone()),
            Err(_) => context
                .service
                .catalog
                .find_row_for_user(&context.user_id, &session_id)
                .ok_or_else(|| session_error(AgentSessionReason::CatalogChanged))?,
        };
        let row = &row;
        resume::ensure_resumable(row)?;
        // The source is still revalidated before launch. The file never enters
        // the renderer or the terminal argv except for Pi's reviewed path-based
        // resume contract.
        let _source = resume::revalidate_source(row, &resume::provider_roots(&context.home))?;
        resume::revalidate_database_session(row, &context.home)?;
        let owning_thread = resolve_resume_thread(
            &context,
            &active_snapshot.key.repository_id,
            row.thread_id.as_deref(),
            requested_thread.as_deref(),
        )?;
        let native_session_id = row
            .native_session_id
            .as_deref()
            .ok_or_else(|| session_error(AgentSessionReason::ResumeUnsupported))?;
        let adapter = providers::adapter(row.provider_id)
            .ok_or_else(|| session_error(AgentSessionReason::ResumeUnsupported))?;

        let (resolved, agent_id, icon) = match adapter.resume() {
            // Agent sessions always reopen in the provider's terminal UI. A
            // Managed agent remains a chat choice for a new conversation, but
            // reopening its provider session never creates or opens an Exec
            // chat, transcript, or git-history surface.
            ResumeContract::ManagedAdapter => (
                {
                    // Pi resumes from the revalidated source path, not the
                    // provider UUID. Its stored locator is deliberately not
                    // accepted as a command-line identifier.
                    let session_id = if row.provider_id == "pi" {
                        ""
                    } else {
                        resume::validated_session_id(native_session_id)?
                    };
                    context
                        .agents
                        .resolve_managed_session_resume_launch(
                            &context.store,
                            &context.user_id,
                            row.provider_id,
                            session_id,
                            row.source_path.as_deref(),
                        )
                        .map_err(|_| session_error(AgentSessionReason::DestinationUnavailable))?
                },
                format!("chat:{}", row.provider_id),
                row.provider_id.to_string(),
            ),
            ResumeContract::TerminalAgent { curated_agent_id } => (
                context
                    .agents
                    .resolve_resume_launch(
                        &context.store,
                        &context.user_id,
                        curated_agent_id,
                        resume::validated_session_id(native_session_id)?,
                    )
                    .map_err(|_| session_error(AgentSessionReason::DestinationUnavailable))?,
                format!("terminal:curated:{curated_agent_id}"),
                curated_agent_id.to_string(),
            ),
        };
        let agent_name = resolved.display_name.clone();
        let ticket = context.service.tickets.issue(
            &context.user_id,
            &owning_thread,
            row.provider_id,
            native_session_id,
            resolved,
        );
        Ok(AgentSessionResumeOutcome::Terminal {
            ticket_id: ticket.ticket_id.clone(),
            thread_id: owning_thread,
            title: row.title.clone(),
            agent_id,
            agent_name,
            icon,
        })
    })
    .await
}

#[allow(clippy::too_many_arguments)]
/// Compose the handover that starts a new session from a previous one.
///
/// The source session is never resumed, mutated, copied, or marked. What
/// travels is described in `continuation`.
#[tauri::command(rename_all = "snake_case")]
pub async fn agent_session_continue(
    app: AppHandle,
    window: WebviewWindow,
    repository_id: String,
    session_id: String,
    destination_agent_id: String,
    thread_id: Option<String>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    agents: State<'_, Arc<TerminalAgentService>>,
    service: State<'_, Arc<AgentSessionService>>,
) -> Result<AgentSessionContinueOutcome, ServiceError> {
    let context = call_context(&app, &window, &auth, &store, &agents, &service)?;
    on_worker(move || {
        let snapshot = snapshot_or_build(&context, &repository_id, thread_id)?;
        let (_active_snapshot, row) = match resume::row_for_token(&snapshot, &session_id) {
            Ok(r) => (snapshot.clone(), r.clone()),
            Err(_) => context
                .service
                .catalog
                .find_row_for_user(&context.user_id, &session_id)
                .ok_or_else(|| session_error(AgentSessionReason::CatalogChanged))?,
        };
        let row = &row;
        let adapter = providers::adapter(row.provider_id)
            .ok_or_else(|| session_error(AgentSessionReason::SourceFormatChanged))?;

        // Resolved before the source is touched, so an unusable choice costs
        // nothing and opens nothing.
        let destination = continuation_destination(&context, &destination_agent_id)?;

        // A handover names the transcript, so the transcript must be proven to
        // exist and to still be the file this row was built from. The proof is
        // the descriptor; it is dropped immediately because nothing here reads
        // the file, and holding an open handle to somebody's session while a
        // dialog is on screen would serve no purpose.
        let source_path = row
            .source_path
            .clone()
            .ok_or_else(|| session_error(AgentSessionReason::ResumeUnsupported))?;
        drop(
            resume::revalidate_source(row, &resume::provider_roots(&context.home))?
                .ok_or_else(|| session_error(AgentSessionReason::SourceUnavailable))?,
        );

        let prompt = continuation::compose(
            adapter,
            &row.title,
            row.recorded_cwd.as_deref(),
            &source_path,
        );
        let display_text = continuation::display_text(adapter.display_name(), &row.title);
        let ticket_id = context.service.issue_continuation(
            &context.user_id,
            destination.clone(),
            prompt,
            display_text.clone(),
        );

        Ok(match destination {
            ContinuationDestination::Managed(harness_id) => {
                types::AgentSessionContinueOutcome::Managed {
                    harness_id,
                    ticket_id,
                    display_text,
                }
            }
            ContinuationDestination::Terminal(agent_id) => {
                // Named from the curated catalog, never from the id: the id is
                // a key, and a surface must not render a key as a name.
                let descriptor = curated_agent(&agent_id)
                    .ok_or_else(|| session_error(AgentSessionReason::DestinationUnavailable))?;
                types::AgentSessionContinueOutcome::Terminal {
                    agent_name: descriptor.display_name.to_string(),
                    // The catalog id is the icon key, matching every other
                    // Terminal agent surface in the app.
                    icon: agent_id.clone(),
                    agent_id: format!("terminal:curated:{agent_id}"),
                    ticket_id,
                }
            }
        })
    })
    .await
}

/// Validate a continuation destination against the catalogs this process owns.
///
/// Both experiences are accepted, and the two are validated by different
/// authorities on purpose. A Managed id is checked for shape and enablement
/// here, with the Harness Host's own `session.create` remaining the final word.
/// A Terminal id is checked against the curated catalog, which is the only
/// thing in this process allowed to turn an id into a program.
///
/// Syntax alone was never enough: an id that parses is not an agent that
/// exists, and offering a destination that cannot start produces a failure that
/// was predictable before the click.
fn continuation_destination(
    context: &CallContext,
    destination_agent_id: &str,
) -> Result<ContinuationDestination, ServiceError> {
    if let Some(agent_id) = destination_agent_id.strip_prefix("terminal:") {
        let launchable = context
            .agents
            .launchable_curated_ids(&context.store, &context.user_id);
        if !launchable.iter().any(|id| id == agent_id) {
            return Err(session_error(AgentSessionReason::DestinationUnavailable));
        }
        return Ok(ContinuationDestination::Terminal(agent_id.to_string()));
    }

    let harness_id = destination_agent_id
        .strip_prefix("chat:")
        .unwrap_or(destination_agent_id);
    let well_formed = !harness_id.is_empty()
        && harness_id.len() <= 64
        && harness_id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_');
    if !well_formed {
        return Err(session_error(AgentSessionReason::DestinationUnavailable));
    }
    let disabled = context
        .store
        .enabled_harness_ids(&context.user_id)
        .map(|enabled| enabled.contains(&format!("!{harness_id}")))
        .unwrap_or(false);
    if disabled {
        return Err(session_error(AgentSessionReason::DestinationUnavailable));
    }
    Ok(ContinuationDestination::Managed(harness_id.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_reason_code_is_namespaced_and_carries_no_detail() {
        for reason in [
            AgentSessionReason::SourceUnavailable,
            AgentSessionReason::SourcePermissionDenied,
            AgentSessionReason::SourceChanged,
            AgentSessionReason::SourceFormatChanged,
            AgentSessionReason::SourceLimited,
            AgentSessionReason::RepositoryUnavailable,
            AgentSessionReason::WorkingCopyUnavailable,
            AgentSessionReason::ResumeUnsupported,
            AgentSessionReason::DestinationUnavailable,
            AgentSessionReason::CatalogChanged,
            AgentSessionReason::TimedOut,
            AgentSessionReason::Internal,
        ] {
            let error = session_error(reason);
            assert!(error.code.starts_with(types::AGENT_SESSION_ERROR_PREFIX));
            assert!(
                !error.message.contains('/'),
                "no path may reach the message"
            );
        }
    }
}
