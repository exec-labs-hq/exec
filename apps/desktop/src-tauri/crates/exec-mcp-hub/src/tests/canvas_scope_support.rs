//! Owned socket fixture: all I/O and serve joins have finite deadlines.
use crate::{Hub, Principal};
use serde_json::Value;
use std::io::{self, BufRead, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::sync::{mpsc, Arc};
use std::thread::{self, JoinHandle};
use std::time::Duration;

pub(super) struct Peer {
    input: BufReader<UnixStream>,
    output: UnixStream,
    serving: Option<JoinHandle<()>>,
    ended: mpsc::Receiver<io::Result<()>>,
}
impl Peer {
    pub(super) fn connect(hub: Arc<Hub>, principal: Principal) -> Self {
        Self::start(hub, principal, false)
    }
    pub(super) fn fail_welcome(hub: Arc<Hub>) -> Self {
        Self::start(hub, Principal::LocalUser, true)
    }
    fn start(hub: Arc<Hub>, principal: Principal, fail_write: bool) -> Self {
        let (output, server) = UnixStream::pair().unwrap();
        output
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        output
            .set_write_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        server
            .set_read_timeout(Some(Duration::from_millis(20)))
            .unwrap();
        server
            .set_write_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let (sent, ended) = mpsc::sync_channel(1);
        let serving = thread::spawn(move || {
            let reader = server.try_clone().unwrap();
            let closer = server.try_clone().unwrap();
            let close = move || {
                let _ = closer.shutdown(Shutdown::Both);
            };
            let result = if fail_write {
                hub.serve(reader, FailWriter, close, principal, &|| false)
            } else {
                hub.serve(reader, server, close, principal, &|| false)
            };
            let _ = sent.send(result);
        });
        Self {
            input: BufReader::new(output.try_clone().unwrap()),
            output,
            serving: Some(serving),
            ended,
        }
    }
    pub(super) fn send(&mut self, value: Value) {
        serde_json::to_writer(&mut self.output, &value).unwrap();
        self.output.write_all(b"\n").unwrap();
    }
    pub(super) fn receive(&mut self) -> Value {
        let mut line = String::new();
        self.input.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }
    pub(super) fn request(&mut self, id: u64, method: &str) -> Value {
        self.send(serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,
            "params":{"protocolVersion":"2025-03-26"}}));
        self.receive()
    }
    pub(super) fn finish(self) -> io::Result<()> {
        match self.output.shutdown(Shutdown::Both) {
            Ok(()) => {}
            // macOS reports this only after the server already closed a refused
            // socket. The serve result is still awaited and joined below.
            Err(error) if error.kind() == io::ErrorKind::NotConnected => {}
            Err(error) => panic!("peer shutdown failed: {error}"),
        }
        self.settled()
    }
    pub(super) fn settled(mut self) -> io::Result<()> {
        let result = self.ended.recv_timeout(Duration::from_secs(2)).unwrap();
        self.serving.take().unwrap().join().unwrap();
        result
    }
}
impl Drop for Peer {
    fn drop(&mut self) {
        if let Some(serving) = self.serving.take() {
            let _ = self.output.shutdown(Shutdown::Both);
            match self.ended.recv_timeout(Duration::from_secs(2)) {
                Ok(_) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                    let _ = serving.join();
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if !thread::panicking() {
                        panic!("owned hub session did not stop");
                    }
                }
            }
        }
    }
}
struct FailWriter;
impl Write for FailWriter {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        Err(io::Error::new(
            io::ErrorKind::BrokenPipe,
            "synthetic write failure",
        ))
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
