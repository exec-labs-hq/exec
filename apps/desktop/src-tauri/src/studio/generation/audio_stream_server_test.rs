#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Loopback HTTP streaming server and scoped temp dir for SL10 audio tests.
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::cloud_api::CloudApiClient;

pub(in super::super) struct ScopedDir(PathBuf);
impl ScopedDir {
    pub(in super::super) fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("sl10-audio-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir.canonicalize().unwrap())
    }
    pub(in super::super) fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for ScopedDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(in super::super) struct StreamReply {
    pub(in super::super) status: u16,
    pub(in super::super) content_type: &'static str,
    pub(in super::super) extra_headers: Vec<(&'static str, &'static str)>,
    pub(in super::super) chunks: Vec<Vec<u8>>,
    pub(in super::super) chunked: bool,
    pub(in super::super) declared_len: Option<u64>,
}

pub(in super::super) fn stream_server(
    reply: StreamReply,
) -> (CloudApiClient, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let client =
        CloudApiClient::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let handle = thread::spawn(move || {
        let until = Instant::now() + Duration::from_secs(3);
        let mut sock = loop {
            match listener.accept() {
                Ok((s, _)) => break s,
                Err(_) if Instant::now() < until => thread::sleep(Duration::from_millis(5)),
                Err(_) => return,
            }
        };
        sock.set_nonblocking(false).unwrap();
        sock.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        sock.set_write_timeout(Some(Duration::from_millis(500)))
            .unwrap();
        let (mut buf, mut req) = ([0u8; 4096], Vec::new());
        while !req.windows(4).any(|w| w == b"\r\n\r\n") {
            match sock.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => req.extend_from_slice(&buf[..n]),
            }
        }
        let mut head = format!(
            "HTTP/1.1 {} OK\r\nContent-Type: {}\r\n",
            reply.status, reply.content_type
        );
        for (k, v) in &reply.extra_headers {
            head.push_str(&format!("{k}: {v}\r\n"));
        }
        if reply.chunked {
            head.push_str("Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
            let _ = sock.write_all(head.as_bytes());
            for chunk in &reply.chunks {
                if write!(sock, "{:X}\r\n", chunk.len()).is_err()
                    || sock.write_all(chunk).is_err()
                    || sock.write_all(b"\r\n").is_err()
                {
                    return;
                }
            }
            let _ = sock.write_all(b"0\r\n\r\n");
        } else {
            let total = reply
                .declared_len
                .unwrap_or_else(|| reply.chunks.iter().map(|c| c.len() as u64).sum());
            head.push_str(&format!(
                "Content-Length: {total}\r\nConnection: close\r\n\r\n"
            ));
            let _ = sock.write_all(head.as_bytes());
            for chunk in &reply.chunks {
                if sock.write_all(chunk).is_err() {
                    return;
                }
            }
        }
    });
    (client, handle)
}
