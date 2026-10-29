use std::io::{BufRead, BufReader, Write};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use exec_mcp_hub::{Hub, Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{ErrorCode, ToolDescriptor, ToolError, ToolOutcome};
use serde_json::{json, Value};

pub(crate) struct Started {
    sender: SyncSender<String>,
    receiver: Mutex<Receiver<String>>,
}

impl Started {
    pub(super) fn register(hub: &Arc<Hub>) -> Arc<Self> {
        let (sender, receiver) = mpsc::sync_channel(64);
        let capture = Arc::new(Self {
            sender,
            receiver: Mutex::new(receiver),
        });
        hub.registry().register(capture.clone()).unwrap();
        capture
    }
}

impl Provider for Started {
    fn id(&self) -> &str {
        "test_session_capture"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![]
    }
    fn call(&self, _call: ToolCall) -> ToolOutcome {
        Err(ToolError::new(ErrorCode::NotFound, "No test tools."))
    }
    fn session_started(
        &self,
        session: &str,
        _project: Option<&str>,
        _workspace: Option<&str>,
        _harness: Option<&str>,
    ) {
        self.sender.try_send(session.to_owned()).unwrap();
    }
}

pub(crate) struct Session {
    pub(crate) id: String,
    stream: UnixStream,
    stopping: Arc<AtomicBool>,
    done: Receiver<()>,
    thread: Option<JoinHandle<()>>,
}

impl Session {
    pub(crate) fn start(hub: &Arc<Hub>, capture: &Started, workspace: Option<&str>) -> Self {
        Self::start_with_token(hub, capture, workspace, None)
    }

    pub(crate) fn start_with_token(
        hub: &Arc<Hub>,
        capture: &Started,
        workspace: Option<&str>,
        token: Option<&str>,
    ) -> Self {
        let (mut agent, server) = UnixStream::pair().unwrap();
        agent
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        server
            .set_read_timeout(Some(Duration::from_millis(20)))
            .unwrap();
        let stopping = Arc::new(AtomicBool::new(false));
        let stop = stopping.clone();
        let hub = hub.clone();
        let (completed, done) = mpsc::sync_channel(1);
        let thread = thread::spawn(move || {
            let reader = server.try_clone().unwrap();
            let closer = server.try_clone().unwrap();
            let result = hub.serve(
                reader,
                server,
                move || {
                    let _ = closer.shutdown(Shutdown::Both);
                },
                Principal::LocalUser,
                &|| stop.load(Ordering::Acquire),
            );
            completed.send(()).unwrap();
            result.unwrap();
        });
        let mut hello = serde_json::to_vec(&json!({
            "t": "hello", "v": 1, "workspace_path": workspace, "token": token,
        }))
        .unwrap();
        hello.push(b'\n');
        agent.write_all(&hello).unwrap();
        let mut welcome = String::new();
        BufReader::new(agent.try_clone().unwrap())
            .read_line(&mut welcome)
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&welcome).unwrap(),
            json!({"t":"welcome","v":1})
        );
        let id = capture
            .receiver
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(2))
            .unwrap();
        Self {
            id,
            stream: agent,
            stopping,
            done,
            thread: Some(thread),
        }
    }

    pub(crate) fn end(&mut self) {
        if let Some(thread) = self.thread.take() {
            self.stopping.store(true, Ordering::Release);
            let _ = self.stream.shutdown(Shutdown::Both);
            self.done.recv_timeout(Duration::from_secs(2)).unwrap();
            thread.join().unwrap();
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.end();
    }
}
