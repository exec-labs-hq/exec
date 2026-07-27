//! Command-line parsing for the `execm` memory sidecar.
//!
//! Why: the binary entrypoint should only start the process. Keeping argument
//! parsing here lets tests and future app hosts construct the same settings
//! without running a full stdin/stdout daemon.
//!
//! Plain English: this file reads flags like `--data-dir` and
//! `--dev-plaintext`, then returns one small settings object for the daemon.

use std::path::PathBuf;

/// Runtime settings chosen from environment variables and CLI flags.
pub struct Args {
    /// Directory that holds WAL, snapshots, indexes, and vault metadata.
    pub(crate) data_dir: PathBuf,
    /// True disables encryption-at-rest for local tests and development.
    pub(crate) dev_plaintext: bool,
}

/// Parse process arguments and environment defaults for the memory daemon.
pub fn parse_args() -> Args {
    let mut data_dir = default_data_dir();
    let mut dev_plaintext = std::env::var("VOXM_DEV_PLAINTEXT").is_ok();
    let argv: Vec<String> = std::env::args().collect();
    let mut i = 1;
    while i < argv.len() {
        match argv[i].as_str() {
            "--data-dir" => {
                if let Some(v) = argv.get(i + 1) {
                    data_dir = PathBuf::from(v);
                    i += 1;
                }
            }
            "--dev-plaintext" => dev_plaintext = true,
            _ => {}
        }
        i += 1;
    }
    Args {
        data_dir,
        dev_plaintext,
    }
}

fn default_data_dir() -> PathBuf {
    std::env::var("VOXM_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(".execm-data"))
}
