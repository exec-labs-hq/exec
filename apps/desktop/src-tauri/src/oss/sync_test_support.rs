//! A minimal local API for provider-sync tests: answers each request with the next scripted status
//! (then 200) and records the bearer and JSON body it saw.

use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Seen {
    pub(super) authorization: String,
    pub(super) body: serde_json::Value,
}

/// A minimal local API: answers each request with the next scripted status (then 200) and records it.
pub(super) struct FakeApi {
    pub(super) port: u16,
    pub(super) seen: Arc<Mutex<Vec<Seen>>>,
}

pub(super) async fn serve(listener: TcpListener, statuses: Vec<u16>, seen: Arc<Mutex<Vec<Seen>>>) {
    let mut script = statuses.into_iter();
    loop {
        let Ok((mut stream, _)) = listener.accept().await else {
            return;
        };
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 2048];
        let (head_end, length) = loop {
            let read = stream.read(&mut chunk).await.unwrap_or(0);
            if read == 0 {
                break (0, 0);
            }
            buffer.extend_from_slice(&chunk[..read]);
            if let Some(end) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&buffer[..end]).to_lowercase();
                let length = head
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length:"))
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                break (end + 4, length);
            }
        };
        while head_end > 0 && buffer.len() < head_end + length {
            let read = stream.read(&mut chunk).await.unwrap_or(0);
            if read == 0 {
                break;
            }
            buffer.extend_from_slice(&chunk[..read]);
        }
        if head_end > 0 {
            let head = String::from_utf8_lossy(&buffer[..head_end]).to_string();
            let authorization = head
                .lines()
                .find(|l| l.to_lowercase().starts_with("authorization:"))
                .map(|l| l.split_once(':').unwrap().1.trim().to_owned())
                .unwrap_or_default();
            let body = serde_json::from_slice(&buffer[head_end..]).unwrap_or_default();
            seen.lock().unwrap().push(Seen {
                authorization,
                body,
            });
        }
        let status = script.next().unwrap_or(200);
        let reply =
            format!("HTTP/1.1 {status} X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        let _ = stream.write_all(reply.as_bytes()).await;
    }
}

pub(super) async fn fake_api(statuses: Vec<u16>) -> FakeApi {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Vec::new()));
    tokio::spawn(serve(listener, statuses, seen.clone()));
    FakeApi { port, seen }
}
