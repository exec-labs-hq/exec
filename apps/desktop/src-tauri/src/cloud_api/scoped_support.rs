#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Owning tests for the epoch-fenced cloud send. Real loopback HTTP, standard
//! library only; every wait has a finite deadline and the server thread is joined.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use exec_domain::cloud_api::{CloudApiClient, ImageProfile, Request};

pub(super) const EXPECTED: u64 = 7;

pub(super) fn request() -> Request<'static> {
    Request::post(
        &["v1", "media", "images"],
        serde_json::json!({"prompt": "x"}),
    )
    .unwrap()
    .with_image_profile(ImageProfile::within(Duration::from_secs(30), 1).unwrap())
    .unwrap()
}

/// Accepts one connection, returns its request head, answers `{"ok":true}`.
pub(super) fn serve_once(listener: TcpListener) -> JoinHandle<Option<String>> {
    serve_once_with(listener, || {})
}

/// Like `serve_once`, but runs `after_head` once the request head has been read and BEFORE the
/// HTTP response is written (the boundary where an account can change after dispatch).
pub(super) fn serve_once_with(
    listener: TcpListener,
    after_head: impl FnOnce() + Send + 'static,
) -> JoinHandle<Option<String>> {
    thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(3);
        let stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(5)),
                Err(_) => return None,
            }
        };
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let head = read_head(&stream);
        after_head();
        let mut stream = stream;
        let body = b"{\"ok\":true}";
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = stream.write_all(body);
        head
    })
}

pub(super) fn read_head(mut stream: &TcpStream) -> Option<String> {
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 2048];
    while !bytes.windows(4).any(|window| window == b"\r\n\r\n") {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return None,
            Ok(count) => bytes.extend_from_slice(&chunk[..count]),
        }
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

pub(super) fn bound() -> (TcpListener, CloudApiClient) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let client =
        CloudApiClient::new(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    (listener, client)
}

pub(super) fn never_connected(listener: &TcpListener) -> bool {
    matches!(
        listener.accept().map(|_| ()).map_err(|e| e.kind()),
        Err(std::io::ErrorKind::WouldBlock)
    )
}
