//! Exercises publication through a real connected client whose peer stops reading.
use super::*;
use std::io::Write;
use std::net::Shutdown;
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const PUBLICATION_BOUND: Duration = Duration::from_secs(4);

pub(super) struct Peer {
    pub(super) client: Arc<DaemonClient>,
    interrupt: UnixStream,
    pub(super) _peer: Option<UnixStream>,
    _root: tempfile::TempDir,
}

impl Peer {
    fn stalled() -> Self {
        let mut peer = Self::connected();
        peer.saturate();
        peer
    }

    pub(super) fn connected() -> Self {
        let temporary = if cfg!(target_os = "macos") {
            std::path::PathBuf::from("/private/tmp")
        } else {
            std::env::temp_dir()
        };
        let root = tempfile::Builder::new()
            .prefix("exec-write-")
            .tempdir_in(temporary)
            .unwrap();
        let path = root.path().join("daemon.sock");
        let listener = UnixListener::bind(&path).unwrap();
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(2);
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(error)
                        if error.kind() == std::io::ErrorKind::WouldBlock
                            && Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(1))
                    }
                    Err(error) => panic!("mock peer could not accept the client: {error}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            assert!(crate::transport::frame::read_frame(&mut reader)
                .unwrap()
                .is_some());
            crate::transport::frame::write_frame(
                &mut stream,
                &serde_json::json!({
                    "t": "auth_ack", "connection_id": "test-connection"
                }),
            )
            .unwrap();
            assert!(crate::transport::frame::read_frame(&mut reader)
                .unwrap()
                .is_some());
            crate::transport::frame::write_frame(
                &mut stream,
                &serde_json::json!({
                    "t": "hello_ack", "connection_id": "test-connection",
                    "version": exec_protocol::EXEC_PROTOCOL_VERSION
                }),
            )
            .unwrap();
            stream
        });
        let client = Arc::new(
            connect_with(
                &path,
                "test-channel",
                ConnectionOptions {
                    principal: None,
                    session_epoch: 0,
                    credential_responder: None,
                    shell_effect_responder: None,
                    tool_provider: None,
                },
            )
            .unwrap(),
        );
        let peer = server.join().unwrap();
        let interrupt = match &client.writer {
            SharedWriter::Local(writer) => writer.stream.lock().unwrap().try_clone().unwrap(),
            SharedWriter::Stdio(_) => unreachable!(),
            #[cfg(feature = "remote-test-harness")]
            SharedWriter::Remote(_) => unreachable!(),
        };
        Self {
            client,
            interrupt,
            _peer: Some(peer),
            _root: root,
        }
    }

    fn saturate(&mut self) {
        // A temporary write-only timeout keeps the client's reader blocking.
        self.interrupt
            .set_write_timeout(Some(Duration::from_millis(50)))
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        let bytes = [b' '; 8192];
        loop {
            assert!(
                Instant::now() < deadline,
                "socket saturation must be finite"
            );
            match self.interrupt.write(&bytes) {
                Ok(0) => panic!("peer closed while saturating the socket"),
                Ok(_) => {}
                Err(error) => {
                    assert!(matches!(
                        error.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ));
                    break;
                }
            }
        }
        self.interrupt.set_write_timeout(None).unwrap();
    }

    fn wait_for_writer(&self) {
        let deadline = Instant::now() + Duration::from_secs(1);
        loop {
            let busy = match &self.client.writer {
                SharedWriter::Local(writer) => writer.stream.try_lock().is_err(),
                SharedWriter::Stdio(_) => unreachable!(),
                #[cfg(feature = "remote-test-harness")]
                SharedWriter::Remote(_) => unreachable!(),
            };
            if busy {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "publication never entered its socket write"
            );
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    fn interrupt(&mut self) {
        if let Some(peer) = self._peer.take() {
            let _ = peer.shutdown(Shutdown::Both);
            drop(peer);
        }
        let _ = self.interrupt.shutdown(Shutdown::Both);
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        self.interrupt();
    }
}

fn publication(
    client: Arc<DaemonClient>,
    epoch: u64,
) -> (
    mpsc::Receiver<Result<(), DaemonClientError>>,
    JoinHandle<()>,
) {
    let (sent, received) = mpsc::channel();
    let thread = std::thread::spawn(move || {
        let _ = sent.send(client.update_session(epoch, None));
    });
    (received, thread)
}

#[test]
fn local_session_publication_is_bounded_when_the_peer_stops_reading() {
    let mut peer = Peer::stalled();
    let (result, writer) = publication(peer.client.clone(), 1);
    let completed = result.recv_timeout(PUBLICATION_BOUND);
    peer.interrupt();
    if completed.is_ok() {
        writer.join().unwrap();
    }
    assert!(
        completed.is_ok(),
        "a stalled daemon must not indefinitely block auth publication"
    );
    assert!(completed.unwrap().is_err());
}

#[test]
fn local_session_publication_budget_includes_a_contending_writer() {
    let mut peer = Peer::stalled();
    let (first_result, first) = publication(peer.client.clone(), 1);
    peer.wait_for_writer();
    let (second_result, second) = publication(peer.client.clone(), 2);
    let completed = second_result.recv_timeout(PUBLICATION_BOUND);
    peer.interrupt();
    if completed.is_ok() {
        assert!(first_result
            .recv_timeout(PUBLICATION_BOUND)
            .unwrap()
            .is_err());
        first.join().unwrap();
        second.join().unwrap();
    }
    assert!(
        completed.is_ok(),
        "waiting for another writer must fit the same publication budget"
    );
    assert!(completed.unwrap().is_err());
}

#[test]
fn closing_a_stalled_local_client_does_not_wait_for_its_writer() {
    let mut peer = Peer::stalled();
    let (writer_result, writer) = publication(peer.client.clone(), 1);
    peer.wait_for_writer();
    let (sent, received) = mpsc::channel();
    let client = peer.client.clone();
    let closing = std::thread::spawn(move || {
        client.close();
        let _ = sent.send(());
    });
    let closed = received.recv_timeout(Duration::from_millis(250));
    peer.interrupt();
    if closed.is_ok() {
        assert!(writer_result
            .recv_timeout(PUBLICATION_BOUND)
            .unwrap()
            .is_err());
        writer.join().unwrap();
        closing.join().unwrap();
    }
    assert!(
        closed.is_ok(),
        "terminal cleanup must interrupt the writer without taking its mutex"
    );
}
