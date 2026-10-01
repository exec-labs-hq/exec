//! Entry point for exec-memoryd binary.

use exec_memoryd::{MemoryConfig, MemoryService};
use std::path::PathBuf;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut data_dir: Option<PathBuf> = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--data-dir" {
            if let Some(val) = args.next() {
                data_dir = Some(PathBuf::from(val));
            }
        }
    }

    let resolved_data_dir = data_dir.unwrap_or_else(|| {
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
        PathBuf::from(home).join(".exec").join("memory")
    });

    println!(
        "[exec-memoryd] Starting with data dir: {}",
        resolved_data_dir.display()
    );
    let config = MemoryConfig::new(resolved_data_dir);
    let service = MemoryService::new(config);

    // Setup signal handler
    let shutdown_coord = service.shutdown_coordinator().clone();
    tokio::spawn(async move {
        tokio::signal::ctrl_c().await.ok();
        shutdown_coord.shutdown();
    });

    service.run().await?;
    Ok(())
}
