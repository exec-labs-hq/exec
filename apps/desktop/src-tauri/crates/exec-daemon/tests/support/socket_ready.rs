#![allow(dead_code)]
//! Waiting for a Unix socket server to be reachable.
//!
//! `bind` makes the socket file appear before `listen` runs, and a connect in that gap is refused.
//! A file that exists is therefore not a server that is ready, so readiness means a connect works.

use std::path::Path;
use std::time::Duration;

/// Polls until a connection to `path` succeeds. Returns false if it never does within `attempts`.
pub async fn wait_until_listening(path: &Path, attempts: u32) -> bool {
    for _ in 0..attempts {
        if tokio::net::UnixStream::connect(path).await.is_ok() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    false
}
