//! A peer that accepts but stops reading cannot pin a protocol client forever.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use exec_memory_protocol::client::MemoryClient;
use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::MemoryOp;
use tokio::net::UnixListener;

struct SocketDir(PathBuf);

impl SocketDir {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("md_{}_{}", std::process::id(), nonce));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn socket(&self) -> PathBuf {
        self.0.join("memory.sock")
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for SocketDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.path());
    }
}

#[tokio::test]
async fn deadline_includes_a_peer_that_does_not_read_the_request() {
    let dir = SocketDir::new();
    let socket = dir.socket();
    let listener = UnixListener::bind(&socket).unwrap();
    let peer = tokio::spawn(async move {
        let (_stream, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
    });
    let client = MemoryClient::new(socket);
    let op = MemoryOp::Search {
        query: "x".repeat(2_000_000),
        task: None,
        project_id: None,
        labels: vec![],
        status: None,
        include_global: true,
        limit: Some(1),
        judge_model: None,
    };

    let bounded = tokio::time::timeout(
        Duration::from_secs(1),
        client.execute_with_timeout(op, Duration::from_millis(50)),
    )
    .await;
    peer.abort();
    assert!(matches!(bounded, Ok(Err(MemoryProtocolError::Timeout(_)))));
}
