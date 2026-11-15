//! A real execd, a native shell offering tools, and an agent on mcp.sock.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use exec_mcp_protocol::tool::{
    Effect, ToolClass, ToolDescriptor, ToolImage, ToolOutcome, ToolOutput,
};
use serde_json::{json, Value};

use crate::client::{connect_with, ConnectionOptions, ToolProvider};
use crate::supervise::Shutdown;
use crate::wire::WirePrincipal;

/// Records which agent sessions ended, as the app's browser tools do.
#[derive(Default)]
struct ShellTools {
    ended: Mutex<Vec<String>>,
}

impl ToolProvider for ShellTools {
    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![ToolDescriptor {
            name: "demo_read".into(),
            title: None,
            description: "Reads something the shell owns.".into(),
            input_schema: json!({ "type": "object" }),
            effect: Effect::Read,
            scope: None,
            timeout_ms: Some(5_000),
            max_in_flight: None,
            class: ToolClass::Call,
        }]
    }

    fn instructions(&self) -> Option<String> {
        Some("Demo guidance.".into())
    }

    fn call(&self, session: &str, tool: &str, arguments: Value, timeout: Duration) -> ToolOutcome {
        assert!(
            timeout > Duration::from_secs(1),
            "the deadline travels with the call"
        );
        Ok(ToolOutput {
            value: json!({ "session": session, "tool": tool, "arguments": arguments }),
            image: Some(ToolImage {
                mime_type: "image/png".into(),
                data: "iVBORw0K".into(),
            }),
        })
    }

    fn session_ended(&self, session: &str) {
        self.ended.lock().unwrap().push(session.to_owned());
    }
}

struct Agent {
    output: UnixStream,
    input: BufReader<UnixStream>,
    next_id: u64,
}

impl Agent {
    fn connect(socket: &Path, token: &str) -> Self {
        let output = UnixStream::connect(socket).expect("mcp.sock accepts");
        output
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut agent = Self {
            input: BufReader::new(output.try_clone().unwrap()),
            output,
            next_id: 0,
        };
        agent.write(json!({"t":"hello","v":1,"token":token}));
        assert_eq!(agent.read()["t"], "welcome");
        agent
    }

    fn write(&mut self, message: Value) {
        let mut line = serde_json::to_vec(&message).unwrap();
        line.push(b'\n');
        self.output.write_all(&line).unwrap();
    }

    fn read(&mut self) -> Value {
        let mut line = String::new();
        self.input.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let id = self.next_id;
        self.write(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}));
        loop {
            let message = self.read();
            if message["id"] == id {
                return message;
            }
        }
    }
}

fn wait_until(what: &str, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if ready() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("{what} never happened");
}

#[test]
fn an_agent_calls_a_tool_the_native_shell_offers() {
    let root = std::env::temp_dir().join(format!(
        "execd-mcp-e2e-{}-{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    std::fs::create_dir_all(&root).unwrap();
    let daemon = crate::boot::boot_test_fixture(&root).expect("boot");
    daemon.services.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
           VALUES('conv-1','thread-1','user-1','One','codex',1,1);"
    ).unwrap();
    daemon.services.accounts.attest_fixture(Some("user-1"));
    use exec_domain::auth_session::AuthSessionPort;
    daemon.services.accounts.current_account().unwrap();
    let now = daemon.services.now_ms();
    let capability = daemon
        .services
        .store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conv-1",
            &exec_domain::store::mcp_capabilities::CapabilityGrant {
                run_id: None,
                orchestration: exec_domain::orchestration::types::OrchestrationAccess::None,
                deadline_at_ms: now + 60_000,
            },
            now,
        )
        .unwrap();
    let socket = daemon.socket_path.clone();
    let mcp_socket = socket.with_file_name(super::SOCKET_NAME);
    let token = daemon.token.value().to_owned();
    let shutdown = Shutdown::new();
    let serve_shutdown = shutdown.clone();
    let server = thread::spawn(move || crate::transport::local::serve(daemon, serve_shutdown));
    wait_until("the daemon socket", || UnixStream::connect(&socket).is_ok());

    let shell_tools = Arc::new(ShellTools::default());
    let shell = connect_with(
        &socket,
        &token,
        ConnectionOptions {
            principal: Some(WirePrincipal {
                user_id: "user-1".into(),
                user: None,
                organization_id: None,
                organization_role: None,
            }),
            session_epoch: 0,
            credential_responder: None,
            shell_effect_responder: None,
            tool_provider: Some(shell_tools.clone()),
        },
    )
    .expect("the shell connects");

    let mut agent = Agent::connect(&mcp_socket, &capability);
    wait_until("the shell's tools to be listed", || {
        let tools = agent.request("tools/list", json!({}));
        tools["result"]["tools"]
            .as_array()
            .is_some_and(|tools| tools.iter().any(|tool| tool["name"] == "demo_read"))
    });
    let checked = agent.request(
        "tools/call",
        json!({
            "name": "lesson_check",
            "arguments": {
                "source": "<lesson title=\"T\"><scene say=\"One.\"><text>Body</text></scene></lesson>"
            }
        }),
    );
    assert_eq!(checked["result"]["structuredContent"]["ok"], true);
    assert_eq!(checked["result"]["structuredContent"]["lessons"], 1);
    assert_eq!(checked["result"]["structuredContent"]["scenes"], 1);
    let init = agent.request("initialize", json!({"protocolVersion":"2025-06-18"}));
    assert_eq!(init["result"]["instructions"], "Demo guidance.");
    let reply = agent.request(
        "tools/call",
        json!({"name":"demo_read","arguments":{"n":1}}),
    );
    assert_eq!(reply["result"]["structuredContent"]["tool"], "demo_read");
    assert_eq!(reply["result"]["structuredContent"]["arguments"]["n"], 1);
    assert_eq!(
        reply["result"]["content"][1],
        json!({ "type": "image", "mimeType": "image/png", "data": "iVBORw0K" }),
        "an image crosses the daemon connection and the hub intact"
    );

    let session = reply["result"]["structuredContent"]["session"]
        .as_str()
        .expect("the call names its agent session")
        .to_owned();
    let second = Agent::connect(&mcp_socket, &capability);
    drop(agent);
    wait_until("the shell to hear the session ended", || {
        !shell_tools.ended.lock().unwrap().is_empty()
    });
    assert_eq!(*shell_tools.ended.lock().unwrap(), [session]);
    let mut agent = second;
    agent.request("initialize", json!({"protocolVersion":"2025-06-18"}));

    shell.close();
    assert_eq!(agent.read()["method"], "notifications/tools/list_changed");
    let gone = agent.request("tools/call", json!({"name":"demo_read","arguments":{}}));
    assert_eq!(
        gone["error"]["code"], -32602,
        "the shell's tools left with it"
    );

    shutdown.request();
    server.join().unwrap().expect("the daemon drains cleanly");
    assert!(!mcp_socket.exists());
}
