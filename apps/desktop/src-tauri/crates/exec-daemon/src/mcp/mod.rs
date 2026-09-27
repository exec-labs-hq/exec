//! Agent tools over MCP: the hub's local listener and Exec's own providers.
//!
//! ```text
//!   exec-mcp ──<data_root>/mcp.sock──▶ listener ──▶ exec_mcp_hub::Hub ──▶ providers
//! ```
//!
//! This socket is separate from `execd.sock` on purpose: an agent reaches
//! tools and nothing else, never execd's operations.

mod app;
mod listener;
mod peer;

#[cfg(test)]
mod e2e_tests;
#[cfg(test)]
mod tests;

pub(crate) use app::AppChannel;
pub use app::AppTools;
pub(crate) use listener::spawn;

/// The socket's file name, beside `execd.sock` in the data root.
pub const SOCKET_NAME: &str = "mcp.sock";
