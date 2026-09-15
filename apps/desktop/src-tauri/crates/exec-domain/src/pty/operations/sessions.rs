//! Terminal-agent and resumed-session creation.

use super::super::*;
use crate::store::Store;
use crate::terminal_agents::TerminalAgentService;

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
) -> Result<(), ServiceError> {
    tokio::task::spawn_blocking(move || {
        let cwd = validate_thread_worktree(&user_id, &thread_id, None, &store)?;
        let launch = agents.resolve_launch(&store, &user_id, &agent_id, prompt.as_deref())?;
        spawn_pty(
            &context,
            owner,
            id,
            thread_id,
            user_id,
            cwd,
            cols,
            rows,
            PtyLaunch::agent(launch.program, launch.args),
            &manager,
            None,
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
) -> Result<(), ServiceError> {
    tokio::task::spawn_blocking(move || {
        let ticket = sessions
            .redeem_ticket(&user_id, &ticket_id)
            .ok_or_else(unavailable_session)?;
        let cwd = validate_thread_worktree(&user_id, &ticket.thread_id, None, &store)?;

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

        let started = spawn_pty(
            &context,
            owner,
            id.clone(),
            ticket.thread_id.clone(),
            user_id,
            cwd,
            cols,
            rows,
            PtyLaunch::agent(ticket.launch.program.clone(), ticket.launch.args.clone()),
            &manager,
            None,
        );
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
