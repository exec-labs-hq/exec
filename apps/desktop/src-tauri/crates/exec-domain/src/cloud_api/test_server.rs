//! Owned loopback HTTP fixture for cloud transport tests. Standard library only:
//! no async runtime feature is assumed. Every wait is bounded; Drop stops and
//! joins the accept thread, and held connections are closed with it.
#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub(super) struct Seen {
    pub request_line: String,
    pub headers: Vec<(String, String)>,
}

pub(super) enum Reply {
    /// Complete raw HTTP response bytes.
    Raw(Vec<u8>),
    /// Keep the connection open and never answer (deadline tests).
    Hold,
}

type Script = Box<dyn Fn(usize, &Seen) -> Reply + Send>;

pub(super) struct Server {
    pub base: String,
    pub seen: Arc<Mutex<Vec<Seen>>>,
    pub accepted: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Server {
    pub(super) fn start(script: impl Fn(usize, &Seen) -> Reply + Send + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let accepted = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let (log, count, halt) = (seen.clone(), accepted.clone(), stop.clone());
        let script: Script = Box::new(script);
        let thread = thread::spawn(move || {
            let mut held: Vec<TcpStream> = Vec::new();
            while !halt.load(Ordering::Acquire) {
                let Ok((stream, _)) = listener.accept() else {
                    thread::sleep(Duration::from_millis(5));
                    continue;
                };
                count.fetch_add(1, Ordering::SeqCst);
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                // A client can refuse an oversized body after its headers; teardown must still join.
                stream
                    .set_write_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let Some(request) = read_request(&stream) else {
                    continue;
                };
                let index = {
                    let mut seen = log.lock().unwrap();
                    seen.push(request);
                    seen.len() - 1
                };
                let reply = {
                    let seen = log.lock().unwrap();
                    script(index, &seen[index])
                };
                match reply {
                    Reply::Raw(bytes) => {
                        let mut stream = stream;
                        let _ = stream.write_all(&bytes);
                        let _ = stream.flush();
                    }
                    Reply::Hold => held.push(stream),
                }
            }
        });
        Self {
            base,
            seen,
            accepted,
            stop,
            thread: Some(thread),
        }
    }

    pub(super) fn requests(&self) -> usize {
        self.seen.lock().unwrap().len()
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

fn read_request(mut stream: &TcpStream) -> Option<Seen> {
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 4096];
    let end = loop {
        if let Some(position) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            break position + 4;
        }
        if Instant::now() > deadline {
            return None;
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return None,
            Ok(count) => bytes.extend_from_slice(&chunk[..count]),
        }
    };
    let head = String::from_utf8_lossy(&bytes[..end]).into_owned();
    let mut lines = head.split("\r\n");
    let request_line = lines.next()?.to_owned();
    let headers: Vec<(String, String)> = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_owned()))
        .collect();
    let length = headers
        .iter()
        .find(|(name, _)| name == "content-length")
        .and_then(|(_, value)| value.parse::<usize>().ok())
        .unwrap_or(0);
    while bytes.len() < end + length {
        if Instant::now() > deadline {
            return None;
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return None,
            Ok(count) => bytes.extend_from_slice(&chunk[..count]),
        }
    }
    Some(Seen {
        request_line,
        headers,
    })
}

/// A complete response with a correct Content-Length.
pub(super) fn response(status: &str, extra: &str, body: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 {status}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    out.extend_from_slice(body);
    out
}

/// Headers declaring `declared` body bytes, followed by no body at all.
pub(super) fn declared_only(status: &str, declared: usize) -> Vec<u8> {
    format!("HTTP/1.1 {status}\r\nContent-Length: {declared}\r\nConnection: close\r\n\r\n")
        .into_bytes()
}

#[test]
fn a_client_that_stops_reading_cannot_hold_server_teardown() {
    use std::sync::mpsc;

    let (writing, started) = mpsc::channel();
    let server = Server::start(move |_, _| {
        writing.send(()).unwrap();
        Reply::Raw(vec![b'a'; 16 * 1024 * 1024])
    });
    let mut client = TcpStream::connect(server.base.trim_start_matches("http://")).unwrap();
    client
        .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
        .unwrap();
    started.recv_timeout(Duration::from_secs(2)).unwrap();
    let (done, finished) = mpsc::channel();
    let teardown = thread::spawn(move || {
        drop(server);
        done.send(()).unwrap();
    });
    let bounded = finished.recv_timeout(Duration::from_secs(5)).is_ok();
    // Release the blocked writer even on a regression, so a failing test leaves no thread behind.
    drop(client);
    teardown.join().unwrap();
    assert!(
        bounded,
        "a stalled response held the server's teardown past its I/O budget"
    );
}
