//! Frame parsing must survive idle waits on a nonblocking local connection.
use super::local_reader::LocalReader;
use std::io::{BufRead, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::sync::mpsc;
use std::time::Duration;

#[test]
fn local_reader_preserves_a_frame_across_socket_readiness_waits() {
    let (socket, mut peer) = UnixStream::pair().unwrap();
    let mut reader = LocalReader::new(socket);
    reader.begin_session().unwrap();
    let mut reader = BufReader::new(reader);
    peer.write_all(b"{\"t\":").unwrap();
    assert_eq!(reader.fill_buf().unwrap(), b"{\"t\":");
    let (sent, received) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        let _ = sent.send(crate::transport::frame::read_frame(&mut reader));
    });
    let early = received.recv_timeout(Duration::from_millis(50));
    peer.write_all(b"\"hello\"}\n").unwrap();
    let frame = match early {
        Ok(result) => result,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            received.recv_timeout(Duration::from_secs(1)).unwrap()
        }
        Err(error) => panic!("reader stopped before the frame completed: {error}"),
    };
    // The completed worker may already have closed its socket endpoint.
    let _ = peer.shutdown(Shutdown::Both);
    worker.join().unwrap();
    assert_eq!(frame.unwrap(), Some(serde_json::json!({ "t": "hello" })));
}

#[test]
fn local_reader_is_woken_by_connection_shutdown() {
    let (socket, peer) = UnixStream::pair().unwrap();
    let interrupt = socket.try_clone().unwrap();
    let mut reader = LocalReader::new(socket);
    reader.begin_session().unwrap();
    let mut reader = BufReader::new(reader);
    let (sent, received) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        let _ = sent.send(crate::transport::frame::read_frame(&mut reader));
    });
    assert!(matches!(
        received.recv_timeout(Duration::from_millis(50)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    interrupt.shutdown(Shutdown::Both).unwrap();
    assert!(received
        .recv_timeout(Duration::from_secs(1))
        .unwrap()
        .unwrap()
        .is_none());
    worker.join().unwrap();
    drop(peer);
}
