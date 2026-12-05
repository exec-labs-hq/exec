use super::*;
use exec_mcp_protocol::jsonrpc::success;
use serde_json::json;
use std::io::BufRead;
use std::time::Duration;

fn fixture() -> (
    Link,
    UnixStream,
    Arc<Mutex<Vec<u8>>>,
    thread::JoinHandle<()>,
) {
    struct Bytes(Arc<Mutex<Vec<u8>>>);
    impl Write for Bytes {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            lock(&self.0).write(bytes)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let (relay, peer) = UnixStream::pair().unwrap();
    let state = Arc::new(Mutex::new(State {
        alive: true,
        pending: HashMap::new(),
        probes: HashMap::new(),
    }));
    let reader = Reader {
        stream: relay.try_clone().unwrap(),
        deadline: None,
    };
    let output = Arc::new(Mutex::new(Vec::new()));
    let reader_output = Output::new(Bytes(output.clone()));
    let reader_state = state.clone();
    let reader_thread = thread::spawn(move || {
        read_replies(
            BufReader::new(reader),
            LineReader::default(),
            &reader_state,
            &reader_output,
        );
    });
    (
        Link {
            stream: relay,
            state,
        },
        peer,
        output,
        reader_thread,
    )
}

#[test]
fn late_own_reply_is_dropped_and_valid_client_string_reply_passes() {
    let (mut link, peer, output, reader) = fixture();
    let internal_id = json!("exec-mcp:1");
    let client_id = json!("client-request");
    assert!(link.expect_reply(&client_id, false));
    let expected = success(&client_id, json!({"ok":true}));

    let (late, wait) = mpsc::channel();
    let response = expected.clone();
    let hub = thread::spawn(move || {
        let mut peer = BufReader::new(peer);
        let mut request = String::new();
        peer.read_line(&mut request).unwrap();
        let request: Value = serde_json::from_str(&request).unwrap();
        wait.recv().unwrap();
        let peer = peer.get_mut();
        write_line(peer, &success(&request["id"], json!({"late":true}))).unwrap();
        write_line(peer, &response).unwrap();
        peer.shutdown(Shutdown::Both).unwrap();
    });
    assert!(link
        .own_request(
            &internal_id,
            "ping",
            json!({}),
            Instant::now() + Duration::from_millis(250)
        )
        .is_none());
    assert!(lock(&link.state).probes.is_empty());
    late.send(()).unwrap();
    reader.join().unwrap();
    hub.join().unwrap();
    let output = lock(&output);
    assert_eq!(serde_json::from_slice::<Value>(&output).unwrap(), expected);
}

#[test]
fn link_death_wakes_its_probe_and_drains_registration() {
    let (mut link, peer, _, reader) = fixture();
    let state = link.state.clone();
    let (done, completed) = mpsc::channel();
    let relay = thread::spawn(move || {
        let reply = link.own_request(
            &json!("exec-mcp:1"),
            "ping",
            json!({}),
            Instant::now() + Duration::from_secs(20),
        );
        done.send(reply).unwrap();
    });
    let mut peer = BufReader::new(peer);
    let mut request = String::new();
    peer.read_line(&mut request).unwrap();
    assert!(!request.is_empty());
    drop(peer);
    assert!(completed
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .is_none());
    relay.join().unwrap();
    reader.join().unwrap();
    let state = lock(&state);
    assert!(!state.alive);
    assert!(state.probes.is_empty());
}
