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

mod auto_launch;
mod credential_helper;
mod endpoint;
mod external;
mod handshake;
mod link;
mod mode;
mod offline;
mod output;
mod relay;
mod socket_deadline;

#[cfg(test)]
mod external_handshake_tests;
#[cfg(test)]
mod tests;

pub use relay::relay;

/// Relay this process's stdin and stdout to the hub. If the hub cannot even be
/// located, keep serving the agent offline rather than exit: an MCP server that
/// dies at startup is marked broken for the agent's whole session.
pub fn run() -> Result<(), String> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if let Some(operation) = credential_helper::parse(&args)? {
        return credential_helper::run(operation);
    }
    let canvas_env = std::env::var(mode::CANVAS_ONLY_ENV).ok();
    let mode = match external::parse(&args)? {
        // Explicit external mode never consumes ambient conversation tokens or Canvas scope.
        Some(_) if canvas_env.as_deref() == Some("1") => {
            return Err("Conflicting exec-mcp modes.".into())
        }
        Some(external) => mode::RelayMode::External(external::ExternalMode::new(
            external,
            std::sync::Arc::new(external::OsStore),
        )),
        None => {
            let scope =
                mode::scope_with_environment(mode::parse_scope(args)?, canvas_env.as_deref());
            mode::RelayMode::from_scope(scope, std::env::var("EXEC_MCP_TOKEN").ok())?
        }
    };
    let socket = endpoint::socket_path()
        .map_err(|reason| eprintln!("exec-mcp: {reason}; Exec's tools are unavailable"))
        .ok();
    let stdin = std::io::stdin();
    let auto_launch = auto_launch::AutoLaunch::for_mode(
        &mode,
        socket.as_deref(),
        std::env::current_exe().ok().as_deref(),
    );
    relay::relay_with_launch(
        socket.as_deref(),
        stdin.lock(),
        std::io::stdout(),
        mode,
        auto_launch,
    )
}
