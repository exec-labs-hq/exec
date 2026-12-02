//! Connection-owned PTY stream commands.
//!
//! A stream request may name a terminal, but never its owner or account. Those
//! come from the authenticated connection and are passed to the portable PTY
//! operations as opaque host-owned capabilities.

use std::sync::Arc;

use exec_domain::event_sink::EventSink;
use exec_domain::execution_context::{AppContext, Clock, PrincipalProvider};
use exec_domain::pty::operations::{create, input, lifecycle, sessions};
use exec_domain::reliability::ServiceError;
use exec_domain::{SubscriberId, VerifiedPrincipal};
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(crate) fn supports(name: &str) -> bool {
    matches!(
        name,
        "pty_close"
            | "pty_close_thread"
            | "pty_create"
            | "pty_create_agent"
            | "pty_create_agent_session"
            | "pty_resize"
            | "pty_sync"
            | "pty_write"
            | "pty_write_agent_prompt"
    )
}

pub(crate) fn dispatch_stream(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    services.ptys.set_home_root(services.home_root.clone());
    let owner = SubscriberId::from_authorized_host_id(context.subscriber_id.clone());
    let user_id = context.principal.user_id.clone();
    match name {
        "pty_create" => {
            let args: CreateArgs = decode(payload)?;
            let app = app_context(services, context.principal.clone());
            create::create_shell(
                &app,
                user_id,
                owner,
                args.id,
                args.thread_id,
                args.cwd,
                args.cols,
                args.rows,
                &services.ptys,
                &services.store,
            )?;
            to_json(&())
        }
        "pty_create_agent" => {
            let args: CreateAgentArgs = decode(payload)?;
            let app = app_context(services, context.principal.clone());
            services.runtime.block_on(sessions::create_agent(
                app,
                user_id,
                owner,
                args.id,
                args.thread_id,
                args.agent_id,
                args.cols,
                args.rows,
                args.prompt,
                services.ptys.clone(),
                services.store.clone(),
                services.terminal_agents.clone(),
                super::pty_user_mcp::capability(services, context),
            ))?;
            to_json(&())
        }
        "pty_create_agent_session" => {
            let args: CreateAgentSessionArgs = decode(payload)?;
            let app = app_context(services, context.principal.clone());
            services.runtime.block_on(sessions::create_agent_session(
                app,
                user_id,
                owner,
                args.id,
                args.ticket_id,
                args.cols,
                args.rows,
                services.ptys.clone(),
                services.store.clone(),
                services.agent_sessions.clone(),
                super::pty_user_mcp::capability(services, context),
            ))?;
            to_json(&())
        }
        "pty_write" => {
            let args: WriteArgs = decode(payload)?;
            input::write(owner, args.id, args.data, &services.ptys)?;
            to_json(&())
        }
        "pty_write_agent_prompt" => {
            let args: WriteAgentPromptArgs = decode(payload)?;
            input::write_agent_prompt(
                owner,
                args.id,
                args.ticket_id,
                &services.ptys,
                &user_id,
                &services.agent_sessions,
            )?;
            to_json(&())
        }
        "pty_resize" => {
            let args: ResizeArgs = decode(payload)?;
            lifecycle::resize(owner, args.id, args.cols, args.rows, &services.ptys)?;
            to_json(&())
        }
        "pty_sync" => {
            let args: SyncArgs = decode(payload)?;
            to_json(&lifecycle::sync(
                owner,
                args.id,
                args.nonce,
                &services.ptys,
            )?)
        }
        "pty_close" => {
            let args: TerminalArgs = decode(payload)?;
            lifecycle::close(services.events.as_ref(), owner, args.id, &services.ptys)?;
            to_json(&())
        }
        "pty_close_thread" => {
            let args: ThreadArgs = decode(payload)?;
            let app = app_context(services, context.principal.clone());
            lifecycle::close_thread(&app, owner, args.thread_id, &services.ptys)?;
            to_json(&())
        }
        other => Err(unsupported(other)),
    }
}

fn app_context(services: &Services, principal: VerifiedPrincipal) -> Arc<AppContext> {
    Arc::new(AppContext::new(
        Arc::new(RequestPrincipal(principal)),
        services.events.clone() as Arc<dyn EventSink>,
        services.clock.clone() as Arc<dyn Clock>,
    ))
}

struct RequestPrincipal(VerifiedPrincipal);

impl PrincipalProvider for RequestPrincipal {
    fn current_principal(&self) -> Option<VerifiedPrincipal> {
        Some(self.0.clone())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateArgs {
    id: String,
    thread_id: String,
    cwd: String,
    cols: u16,
    rows: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateAgentArgs {
    id: String,
    thread_id: String,
    agent_id: String,
    cols: u16,
    rows: u16,
    prompt: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateAgentSessionArgs {
    id: String,
    ticket_id: String,
    cols: u16,
    rows: u16,
}

#[derive(Deserialize)]
struct WriteArgs {
    id: String,
    data: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct WriteAgentPromptArgs {
    id: String,
    ticket_id: String,
}

#[derive(Deserialize)]
struct ResizeArgs {
    id: String,
    cols: u16,
    rows: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SyncArgs {
    id: String,
    nonce: String,
}

#[derive(Deserialize)]
struct TerminalArgs {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ThreadArgs {
    thread_id: String,
}

#[cfg(test)]
mod tests {
    use super::supports;

    #[test]
    fn exposes_exactly_the_pty_stream_inventory() {
        let expected = [
            "pty_close",
            "pty_close_thread",
            "pty_create",
            "pty_create_agent",
            "pty_create_agent_session",
            "pty_resize",
            "pty_sync",
            "pty_write",
            "pty_write_agent_prompt",
        ];
        assert!(expected.iter().all(|name| supports(name)));
        assert!(!supports("harness_session_create"));
        assert!(!supports("pty_snapshot"));
    }
}
