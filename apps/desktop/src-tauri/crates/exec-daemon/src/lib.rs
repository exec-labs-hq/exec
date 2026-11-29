//! execd: the standalone process that owns the exec-domain brain and serves it
//! over a local transport.
//!
//! M6 runs against a temporary data root so it never contends with the desktop
//! app's production lock. M7 points it at the production root and makes the GUI
//! a client of it. The crate is a library plus a thin binary so a future client
//! (app-native) can reuse the wire types and framing without a fork.

pub mod accounts;
pub mod assets;
mod backup_settings;
pub mod boot;
pub mod boot_status;
pub mod capabilities;
pub mod client;
pub mod dispatch;
pub mod lifecycle;
pub mod linux_media;
pub mod lock;
mod loop_engine;
pub mod mcp;
pub mod memory;
pub mod operations;
pub mod orchestration_engine;
pub mod protocol_io;
pub mod remote_tools;
pub mod runner;
pub mod sandbox;
pub mod secrets_file;
pub mod services;
pub mod subscribers;
pub mod supervise;
pub mod transport;
pub mod wire;
pub mod wire_sink;
mod worktree_cleanup;

#[cfg(test)]
mod client_tests;
#[cfg(test)]
mod conformance_tests;
#[cfg(test)]
mod dto_goldens_test;
#[cfg(test)]
mod loops_wire_e2e_tests;
#[cfg(test)]
mod tests_e2e;

use std::path::PathBuf;

/// Boots the daemon on the resolved data root and serves until shutdown.
pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    supervise::install_signal_handlers();
    // The desktop passes --exit-with-parent so the engine never outlives the app
    // that owns it and holds the data-root lock. A standalone or cloud daemon
    // omits it and runs until signalled.
    if exit_with_parent_requested() {
        supervise::watch_parent_exit();
    }
    assets::configure_packaged_harness_assets();
    let config = boot_config_from_args();
    tracing::info!(target: "execd", "exec-daemon data directory ready");

    let daemon = boot::boot_with_config(&config)?;
    tracing::info!(target: "execd", "exec-daemon listening");
    tracing::info!(target: "execd", "exec-daemon token ready");
    // Command-line agents read only their own configuration; give each one
    // Exec's MCP server. Only a real daemon does this, never a test boot.
    if let Some(stub) = exec_domain::mcp_registration::stub_from_environment() {
        exec_domain::mcp_registration::register_installed(stub);
    }

    let shutdown = supervise::Shutdown::new();
    transport::local::serve(daemon, shutdown)?;
    Ok(())
}

/// Resolves explicit process roots. The production supervisor always supplies
/// both flags. The isolated fallback remains solely for direct M6 smoke runs.
pub fn try_run_cli_from_env() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    runner::try_dispatch_cli(&args)
}

/// Resolves explicit process roots. The production supervisor always supplies
/// both flags. The isolated fallback remains solely for direct M6 smoke runs.
fn boot_config_from_args() -> boot::DaemonBootConfig {
    let mut args = std::env::args().skip(1);
    let (mut data_root, mut home_root, mut isolated_qa, mut headless) = (None, None, false, false);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--data-root" => data_root = args.next().map(PathBuf::from),
            "--home-root" => home_root = args.next().map(PathBuf::from),
            "--isolated-qa" => isolated_qa = true,
            "--headless" | "--runner" | "--runner-mode" => headless = true,
            _ => {}
        }
    }
    let data_root = data_root
        .or_else(|| std::env::var("EXECD_DATA_ROOT").ok().map(PathBuf::from))
        .unwrap_or_else(|| std::env::temp_dir().join(format!("execd-{}", std::process::id())));
    let home_root = home_root
        .or_else(|| std::env::var("EXECD_HOME_ROOT").ok().map(PathBuf::from))
        .unwrap_or_else(|| data_root.join("home"));
    let mut config = boot::DaemonBootConfig::new(data_root, home_root);
    config.isolated_qa = isolated_qa;
    config.headless_runner = headless;
    config
}

/// Whether the daemon should exit when its owning process does. Opt-in so a
/// standalone or cloud launch is unaffected.
fn exit_with_parent_requested() -> bool {
    std::env::args()
        .skip(1)
        .any(|arg| arg == "--exit-with-parent")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temporary_boot_config_keeps_test_roots_isolated() {
        let data = PathBuf::from("/tmp/execd-test");
        let config = boot::DaemonBootConfig::temporary(&data);
        assert_eq!(config.data_root, data);
        assert_eq!(config.home_root, PathBuf::from("/tmp/execd-test/home"));
        assert!(!config.isolated_qa);
    }
}

pub mod native_notifications;

mod notification_delivery;

mod notification_readiness;
