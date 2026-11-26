//! Entry point for exec-memoryd; owned by Exec's supervisor when launched there.
use exec_memoryd::{MemoryConfig, MemoryService};
use std::path::PathBuf;

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let mut data_dir = None;
    let mut notes_root = None;
    let mut home_dir = None;
    let mut parent_lifetime = false;
    let mut owner_token = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--data-dir" => {
                data_dir = Some(PathBuf::from(args.next().ok_or("Missing data directory")?))
            }
            "--notes-root" => {
                notes_root = Some(PathBuf::from(args.next().ok_or("Missing notes root")?))
            }
            "--home-dir" => {
                home_dir = Some(PathBuf::from(args.next().ok_or("Missing home directory")?))
            }
            "--parent-lifetime-stdin" => parent_lifetime = true,
            "--owner-token" => owner_token = Some(args.next().ok_or("Missing owner token")?),
            _ => return Err(format!("Unknown argument: {arg}").into()),
        }
    }
    let data_dir = data_dir.unwrap_or_else(|| {
        std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(".exec/memory")
    });
    let mut config = MemoryConfig::new(data_dir);
    if let Some(home) = home_dir {
        config.notes_root = home.join("exec/memory");
        config.home_dir = Some(home);
    }
    if let Some(root) = notes_root {
        config.notes_root = root;
    }
    config.parent_lifetime_stdin = parent_lifetime;
    config.owner_token = owner_token;
    let service = MemoryService::new(config);
    let shutdown = service.shutdown_coordinator().clone();
    tokio::spawn(async move {
        let Ok(mut terminate) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        else {
            shutdown.shutdown();
            return;
        };
        tokio::select! { _=tokio::signal::ctrl_c()=>{}, _=terminate.recv()=>{} }
        shutdown.shutdown();
    });
    service.run().await?;
    Ok(())
}

#[tokio::main]
async fn main() {
    exec_runtime_logging::init("memoryd");
    let result = run().await;
    if result.is_err() {
        tracing::error!(target: "exec-memoryd", "memory daemon stopped with error");
    }
    exec_runtime_logging::shutdown();
    if result.is_err() {
        std::process::exit(1);
    }
}
