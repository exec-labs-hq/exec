//! Owner-scoped Loop archive.

use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::mutation_error;
use crate::dispatch::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "loop_archive" => archive(services, context, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

fn archive(
    services: &Services,
    context: &RequestContext,
    args: LoopArchiveArgs,
) -> Result<serde_json::Value, ServiceError> {
    let archived = services
        .store
        .archive_loop(
            &context.principal.user_id,
            &args.loop_id,
            args.expected_version,
            services.now_ms(),
        )
        .map_err(mutation_error)?;
    services.loop_runtime.wake();
    services.events.publish(
        EventScope::Everyone,
        "exec://loops-changed",
        serde_json::Value::Null,
    );
    to_json(&archived)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct LoopArchiveArgs {
    loop_id: String,
    expected_version: i64,
}

#[cfg(test)]
mod tests {
    use serde::de::DeserializeOwned;

    use super::LoopArchiveArgs;

    fn rejects_unknown<T: DeserializeOwned>(value: serde_json::Value) {
        assert!(serde_json::from_value::<T>(value).is_err());
    }

    #[test]
    fn archive_request_is_strict() {
        assert!(
            serde_json::from_value::<LoopArchiveArgs>(serde_json::json!({
                "loop_id": "loop-1", "expected_version": 1
            }))
            .is_ok()
        );
        rejects_unknown::<LoopArchiveArgs>(serde_json::json!({
            "loop_id": "loop-1", "expected_version": 1, "force": true
        }));
    }
}
