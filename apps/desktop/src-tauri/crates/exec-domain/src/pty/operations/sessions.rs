//! Terminal-agent and resumed-session creation.

use super::super::*;
use crate::orchestration::events::notify_loop_run_changed;
use crate::store::Store;
use crate::terminal_agents::{TerminalAgentService, MANAGED_TERMINAL_PREFIX};

#[allow(clippy::too_many_arguments)]
pub async fn create_agent(
    context: Arc<AppContext>,
    user_id: String,
    owner: SubscriberId,
    id: String,
    thread_id: String,
    agent_id: String,
    cols: u16,
    rows: u16,
    prompt: Option<String>,
    manager: Arc<PtyManager>,
    store: Arc<Store>,
    agents: Arc<TerminalAgentService>,
    user_mcp: Option<TerminalUserMcp>,
) -> Result<(), ServiceError> {
    tokio::task::spawn_blocking(move || {
        let cwd = validate_thread_worktree(&user_id, &thread_id, None, &store)?;
        let launch = agents.resolve_launch(&store, &user_id, &agent_id, prompt.as_deref())?;
        let mut launch = PtyLaunch::agent(launch.program, launch.args)
            .with_workspace_registration(&agent_id, &cwd);
        if let Some(home_root) = manager.home_root() {
            launch = launch.with_home_root(home_root);
        }

        let launch = match user_mcp {
            Some(capability) => {
                capability.apply(launch, &store, &user_id, &thread_id, &id, &agent_id)?
            }
            None => launch,
        };

        // Admit the board Run before the process is live, so the observer's first
        // transition lands on an existing Run. A launch prompt is the objective;
        // without one there is nothing durable to name, so the session runs off
        // the board. Board admission is best-effort: a projection write must
        // never block a person from launching their agent. Plain managed
        // terminal launches stay off the board even when argv carries a prompt.
        if let Some(objective) = prompt.as_deref().map(str::trim).filter(|objective| {
            !objective.is_empty() && !agent_id.starts_with(MANAGED_TERMINAL_PREFIX)
        }) {
            if let Ok(Some(admission)) = store.admit_terminal_run(
                &user_id,
                &thread_id,
                &id,
                &agent_id,
                objective,
                context.clock().now_millis(),
            ) {
                notify_loop_run_changed(context.events().as_ref(), &admission.run_id);
            }
        }

        let observer = TerminalAgentObserver::new(
            store.clone(),
            context.events(),
            user_id.clone(),
            thread_id.clone(),
            id.clone(),
            agent_id.clone(),
            manager.memory_completion_sink(),
        );

        spawn_pty(
            &context,
            owner,
            id,
            thread_id,
            user_id,
            cwd,
            cols,
            rows,
            launch,
            &manager,
            Some(Box::new(observer)),
        )
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

#[allow(clippy::too_many_arguments)]
pub async fn create_agent_session(
    context: Arc<AppContext>,
    user_id: String,
    owner: SubscriberId,
    id: String,
    ticket_id: String,
    cols: u16,
    rows: u16,
    manager: Arc<PtyManager>,
    store: Arc<Store>,
    sessions: Arc<crate::agent_sessions::AgentSessionService>,
    user_mcp: Option<TerminalUserMcp>,
) -> Result<(), ServiceError> {
    tokio::task::spawn_blocking(move || {
        let ticket = sessions
            .redeem_ticket(&user_id, &ticket_id)
            .ok_or_else(unavailable_session)?;
        let cwd = validate_thread_worktree(&user_id, &ticket.thread_id, None, &store)?;
        // The immutable, owner-redeemed ticket identifies its native provider.
        // Antigravity's provider is the curated Antigravity terminal adapter.
        let agent_id = format!("terminal:curated:{}", ticket.provider_id);
        let mut launch =
            PtyLaunch::agent(ticket.launch.program.clone(), ticket.launch.args.clone())
                .with_workspace_registration(&agent_id, &cwd);
        if let Some(home_root) = manager.home_root() {
            launch = launch.with_home_root(home_root);
        }

        let liveness = manager.clone();
        let is_live = move |holder: &str| liveness.is_live(holder);
        if sessions
            .claim_terminal_session(&ticket, &id, &is_live)
            .is_err()
        {
            return Err(pty_error(
                "terminal_session_in_use",
                "This session is already open in another terminal.",
                false,
            ));
        }

        let started = (|| {
            let launch = match user_mcp {
                Some(capability) => {
                    capability.apply(launch, &store, &user_id, &ticket.thread_id, &id, &agent_id)?
                }
                None => launch,
            };
            spawn_pty(
                &context,
                owner,
                id.clone(),
                ticket.thread_id.clone(),
                user_id,
                cwd,
                cols,
                rows,
                launch,
                &manager,
                None,
            )
        })();
        if started.is_err() {
            sessions.release_terminal_session(&id);
        }
        started
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

fn unavailable_session() -> ServiceError {
    pty_error(
        "terminal_session_unavailable",
        "This session is no longer available.",
        false,
    )
}
