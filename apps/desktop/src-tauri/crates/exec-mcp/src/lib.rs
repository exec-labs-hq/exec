//! `exec-mcp`: the one MCP server every agent launches.
//!
//! ```text
//!   agent ──stdio──▶ exec-mcp ──unix socket──▶ execd MCP hub
//! ```
//!
//! It holds no tools and makes no decisions. It finds the hub, relays whole
//! lines both ways (so parallel calls stay parallel), and keeps the agent's
//! session usable while Exec is closed or restarting. Agent configuration
//! only ever names this program's path, so it cannot go stale.

mod endpoint;
mod handshake;
mod link;
mod mode;
mod offline;
mod output;
mod relay;

#[cfg(test)]
mod tests;

pub use relay::relay;

/// Relay this process's stdin and stdout to the hub. If the hub cannot even be
/// located, keep serving the agent offline rather than exit: an MCP server that
/// dies at startup is marked broken for the agent's whole session.
pub fn run() -> Result<(), String> {
    let scope = mode::scope_with_environment(
        mode::parse_scope(std::env::args_os().skip(1))?,
        std::env::var(mode::CANVAS_ONLY_ENV).ok().as_deref(),
    );
    let mode = mode::RelayMode::from_scope(scope, std::env::var("EXEC_MCP_TOKEN").ok())?;
    let socket = endpoint::socket_path()
        .map_err(|reason| eprintln!("exec-mcp: {reason}; Exec's tools are unavailable"))
        .ok();
    let stdin = std::io::stdin();
    relay::relay_with_mode(socket.as_deref(), stdin.lock(), std::io::stdout(), mode)
}
