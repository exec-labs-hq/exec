//! Bring-your-own SSH hosts: account-bound catalog, verified OpenSSH transport,
//! Ed25519 runner identity handshake, and host-qualified request/event routing.

pub mod bootstrap;
mod bootstrap_enroll;
mod bootstrap_install;
mod bootstrap_key;
pub mod catalog;
mod catalog_validation;
pub mod commands;
mod computer_consent;
pub mod endpoint;
pub mod known_hosts;
pub mod qualify;
mod qualify_keys;
mod replacement;
pub(super) mod revocations;
pub mod router;
mod router_aggregate;
mod router_aggregate_reads;
mod router_cache;
mod router_dispatch;
mod router_events;
mod router_session;
pub mod ssh_config;
mod ssh_config_policy;
mod ssh_route;
pub mod transport;
mod transport_handshake;
mod transport_process;
pub mod types;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_aggregate;
#[cfg(test)]
mod tests_aggregate_budget;
#[cfg(test)]
mod tests_endpoint_policy;
#[cfg(test)]
mod tests_routing;
#[cfg(test)]
mod tests_session_fences;

use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tauri::{AppHandle, Manager};

pub use catalog::SshHostCatalog;
pub use router::SshHostRouter;

pub(crate) const MAX_TRACKED_PTYS: usize = 256;
pub(crate) const AGGREGATE_HOST_DEADLINE_MS: i64 = 5_000;
pub(crate) const REMOTE_CALL_DEADLINE_MS: i64 = 40_000;

pub(crate) fn install(
    app: &AppHandle,
    auth: Arc<crate::auth::AuthService>,
    supervisor: Arc<crate::daemon_supervisor::DaemonSupervisor>,
) -> Result<Arc<SshHostRouter>, ServiceError> {
    let data_root = app
        .path()
        .app_data_dir()
        .map_err(|_| ServiceError::internal())?;
    let home_root = crate::qa::home_root(app).map_err(|_| ServiceError::internal())?;
    let catalog = Arc::new(SshHostCatalog::open(&data_root, &home_root)?);
    let router = SshHostRouter::new(app.clone(), auth, supervisor, catalog);
    app.manage(router.clone());
    Ok(router)
}

pub(crate) fn route_unary_or_local(
    app: &AppHandle,
    supervisor: &Arc<crate::daemon_supervisor::DaemonSupervisor>,
    operation: String,
    payload: Value,
) -> Result<Value, ServiceError> {
    if let Some(router) = app.try_state::<Arc<SshHostRouter>>() {
        return router.inner().route_unary(None, &operation, payload);
    }
    supervisor.call(operation, payload)
}

pub(crate) fn route_stream_or_local(
    app: &AppHandle,
    supervisor: &Arc<crate::daemon_supervisor::DaemonSupervisor>,
    operation: String,
    payload: Value,
) -> Result<Value, ServiceError> {
    if let Some(router) = app.try_state::<Arc<SshHostRouter>>() {
        return router.inner().route_stream(&operation, payload);
    }
    supervisor.stream_call(operation, payload)
}

pub(crate) fn dispatch_core_unary_invoke(
    command: String,
    invoke: tauri::ipc::Invoke<tauri::Wry>,
    unavailable: fn() -> ServiceError,
) -> bool {
    let payload = match invoke.message.payload() {
        tauri::ipc::InvokeBody::Json(payload) => payload.clone(),
        tauri::ipc::InvokeBody::Raw(_) => {
            invoke.resolver.reject(ServiceError::new(
                "invalid_request",
                "The request payload could not be read.",
                false,
            ));
            return true;
        }
    };
    let app = invoke.message.webview().app_handle().clone();
    let Some(supervisor) = app.try_state::<Arc<crate::daemon_supervisor::DaemonSupervisor>>()
    else {
        invoke.resolver.reject(unavailable());
        return true;
    };
    let supervisor = supervisor.inner().clone();
    invoke.resolver.respond_async(async move {
        tauri::async_runtime::spawn_blocking(move || {
            route_unary_or_local(&app, &supervisor, command, payload)
        })
        .await
        .map_err(|_| tauri::ipc::InvokeError::from(unavailable()))?
        .map_err(tauri::ipc::InvokeError::from)
    });
    true
}
