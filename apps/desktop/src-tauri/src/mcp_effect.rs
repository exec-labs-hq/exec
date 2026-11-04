//! A blocking tool worker carries its verified call authority through every synchronous effect stage.
//! Native callbacks never perform a blocking daemon request.
use crate::daemon_supervisor::DaemonSupervisor;
mod permits;
use exec_daemon::wire::WireToolContext;
use exec_domain::orchestration::service::PersonalOwner;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
pub(crate) use permits::{Permit, Permits};
use std::{cell::RefCell, sync::Arc};
use tauri::{AppHandle, Manager};

#[derive(Clone)]
struct Authority {
    daemon: Arc<DaemonSupervisor>,
    call_id: String,
    permit: Option<Permit>,
}
thread_local! { static CURRENT: RefCell<Option<Authority>> = const { RefCell::new(None) }; }
pub(crate) struct Guard(Option<Authority>);
impl Drop for Guard {
    fn drop(&mut self) {
        let previous = self.0.take();
        CURRENT.with(|slot| *slot.borrow_mut() = previous);
    }
}

pub(crate) fn enter(
    app: &AppHandle,
    context: Option<&WireToolContext>,
    permit: Option<Permit>,
) -> Result<Guard, ToolError> {
    let current = match context {
        Some(context) => {
            let daemon = app
                .try_state::<Arc<DaemonSupervisor>>()
                .ok_or_else(tool_error)?
                .inner()
                .clone();
            Some(Authority {
                daemon,
                call_id: context.call_id.clone(),
                permit: permit.map(|permit| {
                    permit.with_account(
                        app.try_state::<Arc<crate::auth::AuthService>>()
                            .map(|state| state.inner().clone()),
                    )
                }),
            })
        }
        _ => None,
    };
    let previous = CURRENT.with(|slot| slot.replace(current));
    let guard = Guard(previous);
    check().map_err(|_| tool_error())?;
    Ok(guard)
}

pub(crate) fn check() -> Result<(), ServiceError> {
    authorize().map(|_| ())
}

/// A fresh, blocking daemon check for the exact current call. It returns the verified Personal
/// owner, if any. Worker threads only: native callbacks capture its answer before they queue.
pub(crate) fn authorize() -> Result<Option<PersonalOwner>, ServiceError> {
    let authority = CURRENT.with(|slot| slot.borrow().clone());
    let Some(authority) = authority else {
        return Ok(None);
    };
    if authority
        .permit
        .as_ref()
        .is_some_and(|permit| !permit.live())
    {
        return Err(ServiceError::new(
            "not_allowed",
            "This session's access is not valid.",
            false,
        ));
    }
    let response = authority.daemon.authorize_mcp_tool(authority.call_id)?;
    let authorized = parse_authorized(response)?;
    if let (Some(permit), Some(expiry)) = (&authority.permit, authorized.expires_at_ms) {
        permit.expire_at(expiry);
    }
    Ok(authorized.personal_owner)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Authorized {
    expires_at_ms: Option<i64>,
    #[serde(default)]
    personal_owner: Option<PersonalOwner>,
}

fn parse_authorized(response: serde_json::Value) -> Result<Authorized, ServiceError> {
    serde_json::from_value(response).map_err(|_| ServiceError::internal())
}
fn tool_error() -> ToolError {
    ToolError::new(ErrorCode::NotAllowed, "This session's access is not valid.")
}

/// Captured before queueing a native callback; checking it never blocks the OS thread.
pub(crate) fn capture() -> Option<Permit> {
    CURRENT.with(|slot| {
        slot.borrow()
            .as_ref()
            .and_then(|authority| authority.permit.clone())
    })
}
pub(crate) fn queued_check(permit: &Option<Permit>) -> Result<(), String> {
    if permit.as_ref().is_some_and(|permit| !permit.live()) {
        Err("This session's access is not valid.".into())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::parse_authorized;
    use serde_json::json;

    #[test]
    fn the_daemon_answer_carries_an_optional_verified_personal_owner() {
        let plain = parse_authorized(json!({"expires_at_ms": 5})).unwrap();
        assert!(plain.personal_owner.is_none());
        let owned = parse_authorized(json!({"expires_at_ms": null, "personal_owner": {
            "user_id": "u", "thread_id": "t", "task_id": "c", "source_conversation_id": "w",
            "run_id": "r", "worker_id": "k", "generation": 2
        }}))
        .unwrap();
        assert_eq!(owned.personal_owner.unwrap().generation, Some(2));
        assert!(parse_authorized(json!({"expires_at_ms": 1, "grant": "x"})).is_err());
        assert!(parse_authorized(
            json!({"personal_owner": {"user_id": "u", "capability_id": "x"}})
        )
        .is_err());
    }
}
