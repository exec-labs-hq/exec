use std::fs;

use exec_memory_protocol::frames::{read_frame, write_frame};
use exec_memory_protocol::limits::INGEST_TIMEOUT_MS;
use exec_memory_protocol::requests::MemoryRequest;
use exec_memory_protocol::responses::MemoryResponse;
use exec_memory_protocol::MemoryProtocolError;
use exec_memoryd::ingest::spool::SpoolManager;
use tempfile::Builder;
use tokio::io::AsyncWriteExt;
use tokio::net::UnixListener;
use tokio::process::Command;
use tokio::time::{timeout, Duration};

#[tokio::test]
async fn server_error_response_keeps_hook_event_in_offline_spool() {
    let temp = Builder::new()
        .prefix("memory-hook-")
        .tempdir_in("/tmp")
        .unwrap();
    let config = memory_v2::daemon_config(temp.path());
    config.ensure_directories().unwrap();
    let listener = UnixListener::bind(&config.ingest_socket_path).unwrap();
    let reply = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let request: MemoryRequest =
            serde_json::from_slice(&read_frame(&mut stream).await.unwrap()).unwrap();
        let response = MemoryResponse {
            request_id: request.request_id,
            result: Err(MemoryProtocolError::Internal(
                "simulated database failure".into(),
            )),
        };
        write_frame(&mut stream, &serde_json::to_vec(&response).unwrap())
            .await
            .unwrap();
    });

    let output = Command::new(env!("CARGO_BIN_EXE_exec-memory-ingest"))
        .args([
            "--harness",
            "codex",
            "--session",
            "hook-error-session",
            "--data-dir",
            config.data_dir.to_str().unwrap(),
            "--content",
            "The event must survive a server error",
        ])
        .output()
        .await
        .unwrap();
    reply.await.unwrap();

    assert!(output.status.success());
    assert_eq!(
        SpoolManager::new(config.spool_dir)
            .pending_files()
            .unwrap()
            .len(),
        1,
        "a parsed error response is not successful ingestion"
    );
}

#[tokio::test]
async fn unresponsive_ingest_socket_falls_back_to_spool_within_deadline() {
    let temp = Builder::new()
        .prefix("memory-hook-")
        .tempdir_in("/tmp")
        .unwrap();
    let config = memory_v2::daemon_config(temp.path());
    config.ensure_directories().unwrap();
    let listener = UnixListener::bind(&config.ingest_socket_path).unwrap();
    let server = tokio::spawn(async move {
        let (_stream, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_secs(10)).await;
    });

    let mut command = Command::new(env!("CARGO_BIN_EXE_exec-memory-ingest"));
    command.kill_on_drop(true).args([
        "--harness",
        "codex",
        "--session",
        "hook-timeout-session",
        "--data-dir",
        config.data_dir.to_str().unwrap(),
        "--content",
        "The event must survive a stalled server",
    ]);
    let output = timeout(
        Duration::from_millis(INGEST_TIMEOUT_MS + 5_000),
        command.output(),
    )
    .await;
    server.abort();

    assert!(
        output.is_ok(),
        "the hook must not wait indefinitely for the server"
    );
    assert!(output.unwrap().unwrap().status.success());
    assert_eq!(
        SpoolManager::new(config.spool_dir)
            .pending_files()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn offline_hook_spool_never_persists_raw_secret_content() {
    let temp = Builder::new()
        .prefix("memory-hook-")
        .tempdir_in("/tmp")
        .unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let secret = "hunter2hunter2";
    let output = Command::new(env!("CARGO_BIN_EXE_exec-memory-ingest"))
        .args([
            "--harness",
            "codex",
            "--session",
            "hook-secret-session",
            "--data-dir",
            config.data_dir.to_str().unwrap(),
            "--content",
            "password=hunter2hunter2",
        ])
        .output()
        .await
        .unwrap();

    assert!(output.status.success());
    let files = SpoolManager::new(config.spool_dir).pending_files().unwrap();
    assert_eq!(files.len(), 1);
    let contents = fs::read_to_string(&files[0]).unwrap();
    assert!(
        !contents.contains(secret),
        "spool retained a raw credential"
    );
    assert!(contents.contains("[REDACTED]"));
}

#[tokio::test]
async fn hook_reports_failure_when_full_spool_cannot_retain_event() {
    let temp = Builder::new()
        .prefix("memory-hook-")
        .tempdir_in("/tmp")
        .unwrap();
    let config = memory_v2::daemon_config(temp.path());
    config.ensure_directories().unwrap();
    for index in 0..500 {
        fs::write(config.spool_dir.join(format!("{index:04}.jsonl")), b"\n").unwrap();
    }

    let output = Command::new(env!("CARGO_BIN_EXE_exec-memory-ingest"))
        .args([
            "--harness",
            "codex",
            "--session",
            "hook-full-session",
            "--data-dir",
            config.data_dir.to_str().unwrap(),
            "--content",
            "This event cannot fit in the offline spool",
        ])
        .output()
        .await
        .unwrap();

    assert!(
        !output.status.success(),
        "lost events must not be reported as delivered"
    );
    assert_eq!(
        SpoolManager::new(config.spool_dir)
            .pending_files()
            .unwrap()
            .len(),
        500
    );
}

#[tokio::test]
async fn oversized_stdin_is_omitted_before_it_can_reach_the_spool() {
    let temp = Builder::new()
        .prefix("memory-hook-")
        .tempdir_in("/tmp")
        .unwrap();
    let config = memory_v2::daemon_config(temp.path());
    let mut child = Command::new(env!("CARGO_BIN_EXE_exec-memory-ingest"))
        .args([
            "--harness",
            "codex",
            "--session",
            "hook-large-session",
            "--data-dir",
            config.data_dir.to_str().unwrap(),
        ])
        .stdin(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let oversized = "oversized-content-".repeat(100_000);
    let _ = stdin.write_all(oversized.as_bytes()).await;
    drop(stdin);
    let output = timeout(Duration::from_secs(5), child.wait_with_output())
        .await
        .unwrap()
        .unwrap();

    assert!(output.status.success());
    let files = SpoolManager::new(config.spool_dir).pending_files().unwrap();
    assert_eq!(files.len(), 1);
    let stored = fs::read_to_string(&files[0]).unwrap();
    assert!(stored.contains("Event content exceeded 1 MB and was omitted"));
    assert!(!stored.contains("oversized-content-"));
}

#[path = "support/memory_v2.rs"]
mod memory_v2;
