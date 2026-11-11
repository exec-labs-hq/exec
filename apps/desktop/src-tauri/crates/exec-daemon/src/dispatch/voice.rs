//! Voice operations: the project's voice agent, and the record of a spoken call.
//!
//! Why here: SQLite is owned by this process, so the desktop shell cannot write these rows itself.
//! The shell's voice bridge sends what happened on a call and this area stores it for the signed-in
//! person. The principal always comes from the transport, never from the payload.

use exec_domain::reliability::ServiceError;
use exec_domain::store::{NewRealtimeSession, NewUsageEvent};
use serde::Deserialize;

use super::support::{db_error, decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "voice_project_agent_get"
            | "voice_project_agent_set"
            | "voice_project_agent_clear"
            | "voice_realtime_record"
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ProjectArgs {
    repository_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SetArgs {
    repository_id: String,
    harness_id: String,
    #[serde(default)]
    model_id: Option<String>,
}

/// One thing that happened on a spoken call.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Record {
    SessionStarted {
        id: String,
        #[serde(default)]
        conversation_id: Option<String>,
        provider: String,
        model: String,
        voice: String,
        #[serde(default)]
        predecessor_id: Option<String>,
        surface: String,
        started_at: i64,
    },
    SessionEnded {
        id: String,
        reason: String,
        ended_at: i64,
    },
    Usage {
        request_id: String,
        realtime_session_id: String,
        provider: String,
        model: String,
        input_tokens: i64,
        output_tokens: i64,
        cached_read_tokens: i64,
        audio_input_tokens: i64,
        audio_output_tokens: i64,
        total_tokens: i64,
        #[serde(default)]
        audio_input_ms: i64,
        created_at: i64,
    },
}

/// A store refusal that names something the person did wrong is theirs to read. Everything else is
/// the database being unavailable.
fn store_error(message: String) -> ServiceError {
    match message.as_str() {
        "That agent choice is not valid." | "Project is unavailable." => {
            ServiceError::new("invalid_request", message, false)
        }
        _ => db_error(message),
    }
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let user = &context.principal.user_id;
    match name {
        "voice_project_agent_get" => {
            let args: ProjectArgs = decode(payload)?;
            let saved = services
                .store
                .repository_voice_agent(user, &args.repository_id)
                .map_err(db_error)?;
            to_json(&saved)
        }
        "voice_project_agent_set" => {
            let args: SetArgs = decode(payload)?;
            let saved = services
                .store
                .set_repository_voice_agent(
                    user,
                    &args.repository_id,
                    &args.harness_id,
                    args.model_id.as_deref(),
                    services.now_ms(),
                )
                .map_err(store_error)?;
            to_json(&saved)
        }
        "voice_project_agent_clear" => {
            let args: ProjectArgs = decode(payload)?;
            services
                .store
                .clear_repository_voice_agent(user, &args.repository_id)
                .map_err(db_error)?;
            to_json(&())
        }
        "voice_realtime_record" => {
            record(services, context, decode(payload)?)?;
            to_json(&())
        }
        other => Err(unsupported(other)),
    }
}

fn record(
    services: &Services,
    context: &RequestContext,
    record: Record,
) -> Result<(), ServiceError> {
    let user = &context.principal.user_id;
    match record {
        Record::SessionStarted {
            id,
            conversation_id,
            provider,
            model,
            voice,
            predecessor_id,
            surface,
            started_at,
        } => services
            .store
            .insert_realtime_session(NewRealtimeSession {
                id: &id,
                conversation_id: conversation_id.as_deref(),
                user_id: user,
                provider: &provider,
                model: &model,
                voice: &voice,
                predecessor_id: predecessor_id.as_deref(),
                surface: &surface,
                started_at,
            })
            .map_err(db_error),
        Record::SessionEnded {
            id,
            reason,
            ended_at,
        } => services
            .store
            .end_realtime_session(user, &id, &reason, ended_at)
            .map_err(db_error),
        Record::Usage {
            request_id,
            realtime_session_id,
            provider,
            model,
            input_tokens,
            output_tokens,
            cached_read_tokens,
            audio_input_tokens,
            audio_output_tokens,
            total_tokens,
            audio_input_ms,
            created_at,
        } => services
            .store
            .record_usage_event(NewUsageEvent {
                id: &request_id,
                request_id: &request_id,
                user_id: user,
                // The organization active now, stamped once and never rewritten, so a later
                // workspace switch cannot re-attribute this call.
                organization_id: context.principal.organization_id.as_deref(),
                thread_id: None,
                realtime_session_id: Some(&realtime_session_id),
                capability: "realtime",
                path: "direct",
                provider: &provider,
                model_requested: &model,
                model_resolved: &model,
                status: "ok",
                cost_source: "",
                cost_accuracy: "unknown",
                cost_status: "unavailable",
                input_tokens,
                output_tokens,
                cached_read_tokens,
                audio_input_tokens,
                audio_output_tokens,
                total_tokens,
                audio_input_ms,
                audio_output_ms: 0,
                total_cost_usd: "0",
                now: created_at,
                synced_at: None,
            })
            .map_err(db_error),
    }
}

#[cfg(test)]
#[path = "voice_tests.rs"]
mod tests;

/// Only the authenticated native accounting envelope may retain an earlier call's principal.
pub(crate) fn record_native(
    services: &Services,
    principal: exec_domain::VerifiedPrincipal,
    payload: serde_json::Value,
) -> Result<(), ServiceError> {
    let context = RequestContext {
        principal,
        subscriber_id: "native-voice-accounting".into(),
        control: None,
    };
    record(services, &context, decode(payload)?)
}
