//! Agent tools over MCP: the hub's local listener and Exec's own providers.
//!
//! ```text
//!   exec-mcp ──<data_root>/mcp.sock──▶ listener ──▶ exec_mcp_hub::Hub ──▶ providers
//! ```
//!
//! This socket is separate from `execd.sock` on purpose: an agent reaches
//! tools and nothing else, never execd's operations.

mod app;
mod authority;
mod canvas_extension_scope;
mod canvas_grants;
mod canvas_grants_authority;
mod composed_authority;
mod exec_ui;
mod external;
pub mod launch_check;
mod listener;
mod loops;
mod orchestration;
mod peer;
mod terminal;

#[cfg(test)]
mod canvas_tests;
#[cfg(test)]
mod e2e_tests;
#[cfg(test)]
mod exec_ui_tests;
#[cfg(test)]
mod loops_tests;
#[cfg(test)]
mod tests;

pub use app::AppTools;
pub(crate) use app::{AppChannel, TrustedToolCall};
pub(crate) use authority::{stored_scope, StoreAuthority};
pub use canvas_grants::CanvasGrants;
pub(crate) use composed_authority::ComposedAuthority;
pub(crate) use exec_ui::ExecUiProvider;
pub(crate) use external::credential_hash as external_hash;
pub(crate) use listener::spawn;
#[cfg(test)]
pub(crate) use listener::spawn_with_relay;
pub(crate) use loops::LoopsProvider;
pub(crate) use orchestration::register as register_orchestration;
#[cfg(test)]
pub(crate) use orchestration::OrchestrationProvider;

pub(crate) fn register_builtin(
    registry: &exec_mcp_hub::Registry,
    store: std::sync::Arc<exec_domain::store::Store>,
    clock: std::sync::Arc<exec_domain::SystemClock>,
    events: std::sync::Arc<dyn exec_domain::event_sink::EventSink>,
    swarm: exec_domain::orchestration::service::OrchestrationService,
) -> Result<(), String> {
    registry.register(LoopsProvider::with_swarm(store, clock, events, swarm))?;
    registry.register(ExecUiProvider::new())
}
/// The socket's file name, beside `execd.sock` in the data root.
pub const SOCKET_NAME: &str = "mcp.sock";

#[cfg(test)]
mod external_tests;
