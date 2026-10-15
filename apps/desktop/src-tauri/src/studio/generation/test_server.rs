#![allow(clippy::unwrap_used, clippy::expect_used)]
//! A real loopback HTTP server shared by the deadline tests (no AppHandle, no provider, no charge).
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use exec_domain::cloud_api::CloudApiClient;

/// One request the server saw: the raw header block and the body.
pub(super) struct Seen {
    pub(super) headers: String,
    pub(super) body: Vec<u8>,
}
type Script = Arc<Mutex<VecDeque<(u16, Vec<u8>)>>>;

pub(super) struct Server {
    pub(super) client: CloudApiClient,
    seen: Arc<Mutex<Vec<Seen>>>,
    accepted: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}
impl Server {
    /// Replies `{"ok":true}` after `reply_delay`; counts accepted connections.
    pub(super) fn start(reply_delay: Duration) -> Self {
        Self::serve(reply_delay, Script::default())
    }

    /// Replies with each `(status, body)` in order, then `{"ok":true}`; records every request.
    pub(super) fn scripted(replies: Vec<(u16, Vec<u8>)>) -> Self {
        Self::serve(Duration::ZERO, Arc::new(Mutex::new(replies.into())))
    }

    fn serve(reply_delay: Duration, script: Script) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let client =
            CloudApiClient::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let accepted = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let (count, halt) = (accepted.clone(), stop.clone());
        let seen_requests: Arc<Mutex<Vec<Seen>>> = Arc::default();
        let log = seen_requests.clone();
        let thread = thread::spawn(move || {
            let until = Instant::now() + Duration::from_secs(6);
            while !halt.load(Ordering::Acquire) && Instant::now() < until {
                let Ok((mut stream, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(5));
                    continue;
                };
                count.fetch_add(1, Ordering::AcqRel);
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let (mut seen, mut chunk) = (Vec::new(), [0u8; 2048]);
                while !seen.windows(4).any(|window| window == b"\r\n\r\n") {
                    match stream.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(read) => seen.extend_from_slice(&chunk[..read]),
                    }
                }
                let split = seen
                    .windows(4)
                    .position(|window| window == b"\r\n\r\n")
                    .map_or(seen.len(), |at| at + 4);
                let headers = String::from_utf8_lossy(&seen[..split]).into_owned();
                let wanted = headers
                    .to_lowercase()
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length:")?.trim().parse().ok())
                    .unwrap_or(0usize);
                let mut body = seen[split..].to_vec();
                while body.len() < wanted {
                    match stream.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(read) => body.extend_from_slice(&chunk[..read]),
                    }
                }
                log.lock().unwrap().push(Seen { headers, body });
                thread::sleep(reply_delay);
                let (status, body) = script
                    .lock()
                    .unwrap()
                    .pop_front()
                    .unwrap_or((200, b"{\"ok\":true}".to_vec()));
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(&body);
            }
        });
        Self {
            client,
            seen: seen_requests,
            accepted,
            stop,
            thread: Some(thread),
        }
    }
    pub(super) fn requests(&self) -> Vec<Seen> {
        std::mem::take(&mut *self.seen.lock().unwrap())
    }
    pub(super) fn accepted(&self) -> usize {
        self.accepted.load(Ordering::Acquire)
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

pub(super) struct Probe(pub(super) Arc<AtomicBool>);
impl Drop for Probe {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}
