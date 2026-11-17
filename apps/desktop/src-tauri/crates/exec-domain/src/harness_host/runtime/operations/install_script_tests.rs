use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::{download, persist, prepare, MAX_SCRIPT_BYTES, RUNNER};

const SCRIPT: &[u8] = b"#!/bin/sh\nprintf 'vendor installer fixture\\n'\n";

/// One bounded, local response. Dropping a test aborts the fixture task.
struct Server {
    url: String,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn serve(head: Vec<u8>, delayed: Option<Vec<u8>>) -> Server {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/install", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        let Ok((mut socket, _)) = listener.accept().await else {
            return;
        };
        let mut request = [0; 2048];
        if socket.read(&mut request).await.is_err() {
            return;
        }
        if socket.write_all(&head).await.is_err() {
            return;
        }
        if let Some(tail) = delayed {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let _ = socket.write_all(&tail).await;
        }
    });
    Server { url, task }
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .unwrap()
}

fn response(status: &str, body: &[u8]) -> Vec<u8> {
    let mut result = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    result.extend_from_slice(body);
    result
}

#[tokio::test]
async fn download_returns_only_the_complete_vendor_script() {
    let server = serve(response("200 OK", SCRIPT), None).await;
    assert_eq!(download(&client(), &server.url).await.unwrap(), SCRIPT);
}

#[tokio::test]
async fn unsuccessful_or_non_script_responses_are_refused() {
    for (status, body) in [
        ("500 Internal Server Error", SCRIPT),
        ("200 OK", b"".as_slice()),
        ("200 OK", b"<!doctype html><html>Sign in</html>".as_slice()),
        ("200 OK", b"#!/bin/sh\nprintf ok\0\n".as_slice()),
    ] {
        let server = serve(response(status, body), None).await;
        let error = download(&client(), &server.url).await.unwrap_err();
        assert_eq!(error.code, "harness_install_download_failed");
        assert!(error.retryable);
    }
}

#[tokio::test]
async fn truncated_responses_never_become_an_executable_script() {
    let mut raw = b"HTTP/1.1 200 OK\r\nContent-Length: 500\r\nConnection: close\r\n\r\n".to_vec();
    raw.extend_from_slice(SCRIPT);
    let server = serve(raw, None).await;
    assert!(download(&client(), &server.url).await.is_err());
}

#[tokio::test]
async fn excessive_content_length_is_refused_before_reading_the_body() {
    let raw = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        MAX_SCRIPT_BYTES + 1
    );
    let server = serve(raw.into_bytes(), None).await;
    assert!(download(&client(), &server.url).await.is_err());
}

#[tokio::test]
async fn unknown_length_and_chunked_bodies_cannot_exceed_the_byte_limit() {
    let mut oversized = SCRIPT.to_vec();
    oversized.resize(MAX_SCRIPT_BYTES + 1, b' ');
    let mut close_delimited = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
    close_delimited.extend_from_slice(&oversized);
    let mut chunked = format!(
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n",
        oversized.len()
    )
    .into_bytes();
    chunked.extend_from_slice(&oversized);
    chunked.extend_from_slice(b"\r\n0\r\n\r\n");
    for raw in [close_delimited, chunked] {
        let server = serve(raw, None).await;
        assert!(download(&client(), &server.url).await.is_err());
    }
}

#[tokio::test]
async fn the_size_limit_allows_a_complete_script_at_the_boundary() {
    let mut body = SCRIPT.to_vec();
    body.resize(MAX_SCRIPT_BYTES, b' ');
    let server = serve(response("200 OK", &body), None).await;
    assert_eq!(download(&client(), &server.url).await.unwrap(), body);
}

#[tokio::test]
async fn request_timeout_covers_the_response_body() {
    let raw = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        SCRIPT.len()
    );
    let server = serve(raw.into_bytes(), Some(SCRIPT.to_vec())).await;
    let bounded_client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(50))
        .build()
        .unwrap();
    assert!(download(&bounded_client, &server.url).await.is_err());
}

#[tokio::test]
async fn production_preparation_refuses_plain_http_before_persistence() {
    let error = prepare("http://127.0.0.1:1/install").await.err().unwrap();
    assert_eq!(error.code, "harness_install_download_failed");
}

#[tokio::test]
async fn dropping_a_prepared_install_cleans_up_when_terminal_cannot_open() {
    let prepared = persist(SCRIPT.to_vec()).await.unwrap();
    let path = prepared.0.path().to_path_buf();
    assert_eq!(
        tokio::fs::read(path.join("vendor.sh")).await.unwrap(),
        SCRIPT
    );
    assert_eq!(
        tokio::fs::read_to_string(path.join("run.sh"))
            .await
            .unwrap(),
        RUNNER
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let permissions = path.metadata().unwrap().permissions().mode();
        assert_eq!(permissions & 0o077, 0, "installer directory is owner-only");
    }
    let args = prepared.arguments("/bin/sh");
    assert_eq!(args[0], path.join("run.sh").into_os_string());
    assert_eq!(args[1], path.as_os_str());
    assert_eq!(args[2], "/bin/sh");
    drop(prepared);
    assert!(!path.exists());
}

#[tokio::test]
async fn startup_timeout_cleans_the_unconsumed_installer() {
    let prepared = persist(SCRIPT.to_vec()).await.unwrap();
    let path = prepared.0.path().to_path_buf();
    let error = prepared.confirm_started(Duration::ZERO).await.unwrap_err();
    assert_eq!(error.code, "harness_install_start_unconfirmed");
    assert!(!path.exists());
}

#[tokio::test]
async fn delayed_start_preserves_files_until_the_runner_takes_ownership() {
    let prepared = persist(SCRIPT.to_vec()).await.unwrap();
    let path = prepared.0.path().to_path_buf();
    let delayed_path = path.clone();
    let marker = async move {
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(delayed_path.join("vendor.sh").exists());
        tokio::fs::write(delayed_path.join("started"), b"")
            .await
            .unwrap();
    };
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    let (result, ()) = tokio::join!(prepared.handoff(deadline), marker);
    result.unwrap();
    assert!(path.join("vendor.sh").exists());
    tokio::fs::remove_dir_all(path).await.unwrap();
}

#[tokio::test]
async fn a_runner_that_finished_before_confirmation_is_accepted() {
    let prepared = persist(SCRIPT.to_vec()).await.unwrap();
    tokio::fs::remove_dir_all(prepared.0.path()).await.unwrap();
    prepared.confirm_started(Duration::ZERO).await.unwrap();
}

#[cfg(unix)]
async fn assert_runner_exit(code: i32) {
    let parent = tempfile::tempdir().unwrap();
    let preserved = parent.path().join("keep.txt");
    tokio::fs::write(&preserved, b"keep").await.unwrap();
    let vendor = format!("#!/bin/sh\nprintf 'fixture ran\\n'\nexit {code}\n");
    let prepared = persist(vendor.into_bytes()).await.unwrap();
    let original = prepared.0.path().to_path_buf();
    let arguments = prepared.arguments("/bin/sh");
    tokio::fs::write(original.join("started"), b"")
        .await
        .unwrap();
    prepared
        .handoff(tokio::time::Instant::now() + Duration::from_secs(2))
        .await
        .unwrap();
    assert!(
        original.join("run.sh").exists(),
        "handoff keeps queued files"
    );
    let path = parent.path().join("install ' ; $(touch injected)");
    tokio::fs::rename(&original, &path).await.unwrap();
    assert_eq!(arguments.len(), 3);
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::process::Command::new("/bin/bash")
            .arg(path.join("run.sh"))
            .arg(&path)
            .arg("/bin/sh")
            .current_dir(parent.path())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .expect("fixture runner must finish")
    .unwrap();
    assert_eq!(output.status.code(), Some(code));
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(stdout.contains("fixture ran"));
    assert!(stdout.contains(if code == 0 {
        "Installer finished"
    } else {
        "Installation did not finish"
    }));
    assert!(
        !path.exists(),
        "runner cleans its owned files and directory"
    );
    assert!(
        !parent.path().join("injected").exists(),
        "paths remain literal"
    );
    assert_eq!(tokio::fs::read(preserved).await.unwrap(), b"keep");
}

#[cfg(unix)]
#[tokio::test]
async fn runner_cleans_up_after_success_with_literal_path_arguments() {
    assert_runner_exit(0).await;
}

#[cfg(unix)]
#[tokio::test]
async fn runner_cleans_up_after_failure_and_preserves_the_vendor_exit_code() {
    assert_runner_exit(23).await;
}
