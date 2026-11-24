//! Terminal-agent catalog and definition operations.
//!
//! The service resolves executables and verifies drafts inside execd, where the
//! Store and catalog live. The desktop shell only re-emits the changed event to
//! its webviews after the daemon has committed a mutation.

use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::reliability::ServiceError;
use exec_domain::terminal_agents::{TerminalAgentDraft, TerminalAgentService};
use serde::{Deserialize, Serialize};

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

const CATALOG_CHANGED: &str = "terminal-agents-changed";

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "terminal_agent_catalog"
            | "terminal_agent_refresh"
            | "terminal_agent_test_draft"
            | "terminal_agent_save"
            | "terminal_agent_remove"
            | "terminal_agent_set_enabled"
            | "terminal_agent_set_executable"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let principal = &context.principal;
    let user_id = &principal.user_id;
    let agents = &services.terminal_agents;
    match name {
        "terminal_agent_catalog" => to_json(
            &agents
                .catalog(&services.store, user_id)
                .map_err(|_| ServiceError::internal())?,
        ),
        "terminal_agent_refresh" => {
            refresh_and_announce(services, user_id, agents);
            to_json(&())
        }
        "terminal_agent_test_draft" => {
            let args: TestDraftArgs = decode(payload)?;
            to_json(&Verification::from(agents.test_draft(&args.draft)?))
        }
        "terminal_agent_save" => {
            let args: SaveArgs = decode(payload)?;
            let saved = agents.save_custom(
                &services.store,
                user_id,
                args.agent_id.as_deref(),
                &args.draft,
            )?;
            announce(services, agents.revision());
            to_json(&saved)
        }
        "terminal_agent_remove" => {
            let args: AgentArgs = decode(payload)?;
            agents.remove_custom(&services.store, user_id, &args.agent_id)?;
            announce(services, agents.revision());
            to_json(&())
        }
        "terminal_agent_set_enabled" => {
            let args: SetEnabledArgs = decode(payload)?;
            agents.set_enabled(&services.store, user_id, &args.agent_id, args.enabled)?;
            announce(services, agents.revision());
            to_json(&())
        }
        "terminal_agent_set_executable" => {
            let args: SetExecutableArgs = decode(payload)?;
            agents.set_curated_executable(
                &services.store,
                user_id,
                &args.agent_id,
                args.path.as_deref(),
            )?;
            announce(services, agents.revision());
            to_json(&())
        }
        other => Err(unsupported(other)),
    }
}

fn refresh_and_announce(services: &Services, user_id: &str, agents: &TerminalAgentService) {
    let before = agents.revision();
    if agents.refresh_versions(&services.store, user_id).is_ok() && agents.revision() != before {
        announce(services, agents.revision());
    }
}

pub(super) fn announce(services: &Services, revision: u64) {
    services.events.publish(
        EventScope::Everyone,
        CATALOG_CHANGED,
        serde_json::json!(revision),
    );
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct TestDraftArgs {
    draft: TerminalAgentDraft,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SaveArgs {
    agent_id: Option<String>,
    draft: TerminalAgentDraft,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct AgentArgs {
    agent_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SetEnabledArgs {
    agent_id: String,
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SetExecutableArgs {
    agent_id: String,
    path: Option<String>,
}

/// Renderer-safe proof of one draft probe. This is intentionally a local wire
/// shape instead of a desktop type, so execd remains Tauri-free.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Verification {
    verified: bool,
    version: Option<String>,
    reason: Option<&'static str>,
}

impl From<exec_domain::terminal_agents::ProbeResult> for Verification {
    fn from(value: exec_domain::terminal_agents::ProbeResult) -> Self {
        Self {
            verified: value.succeeded(),
            version: value.version,
            reason: value.reason,
        }
    }
}
