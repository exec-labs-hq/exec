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
mod canvas_grants;
mod canvas_grants_authority;
mod composed_authority;
mod listener;
mod loops;
mod peer;

#[cfg(test)]
mod canvas_tests;
#[cfg(test)]
mod e2e_tests;
#[cfg(test)]
mod loops_tests;
#[cfg(test)]
mod tests;

pub use app::AppTools;
pub(crate) use app::{AppChannel, TrustedToolCall};
pub(crate) use authority::StoreAuthority;
pub use canvas_grants::CanvasGrants;
pub(crate) use composed_authority::ComposedAuthority;
pub(crate) use listener::spawn;
pub(crate) use loops::LoopsProvider;

/// The socket's file name, beside `execd.sock` in the data root.
pub const SOCKET_NAME: &str = "mcp.sock";
