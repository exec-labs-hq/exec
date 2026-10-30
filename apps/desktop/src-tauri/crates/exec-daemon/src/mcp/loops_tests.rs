//! An agent with a conversation capability reports through the real hub.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::store::Store;
use exec_domain::{Clock, SystemClock};
use exec_mcp_hub::{Hub, Principal};
use serde_json::{json, Value};

use super::{LoopsProvider, StoreAuthority};

#[derive(Default)]
struct Events(Mutex<Vec<String>>);

impl EventSink for Events {
    fn publish(&self, _: EventScope, event: &str, _: Value) {
        self.0.lock().unwrap().push(event.to_string());
    }
}

struct Fixture {
    hub: Arc<Hub>,
    store: Arc<Store>,
    events: Arc<Events>,
    token: String,
}

fn fixture() -> Fixture {
    let store = Arc::new(Store::open_in_memory().unwrap());
    let clock = Arc::new(SystemClock);
    let now = clock.now_millis();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
               VALUES('conv-1','thread-1','user-1','One','codex',1,1);
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
               VALUES('conv-chat','thread-1','user-1','Chat','codex',1,1);
             INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,time_limit_seconds,
                               plan_policy,created_at_ms,updated_at_ms)
               VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Keep CI green',3600,'none',1,1);
             INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                              thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                              report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id,pursuit_deadline_at_ms)
               VALUES('run-1','loop-1',1,'user-1','','repo-1',1,'manual','thread-1','conv-1','running','b',60,1,1,1,'run-1',{});",
            now + 3_600_000
        ))
        .unwrap();
    let token = store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conv-1",
            &exec_domain::store::mcp_capabilities::CapabilityGrant {
                run_id: Some("run-1".into()),
                orchestration: exec_domain::orchestration::types::OrchestrationAccess::None,
                deadline_at_ms: now + 3_600_000,
            },
            now,
        )
        .unwrap();
    let events = Arc::new(Events::default());
    let hub = Hub::new();
    hub.set_authority(StoreAuthority::new(store.clone(), clock.clone()));
    hub.registry()
        .register(LoopsProvider::new(store.clone(), clock, events.clone()))
        .unwrap();
    Fixture {
        hub,
        store,
        events,
        token,
    }
}

struct Agent {
    output: UnixStream,
    input: BufReader<UnixStream>,
    next: u64,
}

impl Agent {
    fn connect(hub: &Arc<Hub>, token: Option<&str>) -> (Self, Value) {
        let (agent, server) = UnixStream::pair().unwrap();
        server
            .set_read_timeout(Some(Duration::from_millis(20)))
            .unwrap();
        let hub = hub.clone();
        thread::spawn(move || {
            let reader = server.try_clone().unwrap();
            let closer = server.try_clone().unwrap();
            let _ = hub.serve(
                reader,
                server,
                move || {
                    let _ = closer.shutdown(std::net::Shutdown::Both);
                },
                Principal::LocalUser,
                &|| false,
            );
        });
        agent
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut agent = Self {
            input: BufReader::new(agent.try_clone().unwrap()),
            output: agent,
            next: 0,
        };
        agent.write(match token {
            Some(token) => json!({"t":"hello","v":1,"token":token}),
            None => json!({"t":"hello","v":1}),
        });
        let reply = agent.read();
        (agent, reply)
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

    fn call(&mut self, tool: &str, arguments: Value) -> Value {
        self.next += 1;
        let id = self.next;
        self.write(json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":tool,"arguments":arguments}}));
        loop {
            let message = self.read();
            if message["id"] == id {
                return message["result"].clone();
            }
        }
    }
}

fn text(result: &Value) -> Value {
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn the_agent_reads_its_status_and_reports_through_the_hub() {
    let fx = fixture();
    let (mut agent, welcome) = Agent::connect(&fx.hub, Some(&fx.token));
    assert_eq!(welcome["t"], "welcome");
    let status = text(&agent.call("loop_status", json!({})));
    assert_eq!(status["loop"]["goal"], "Keep CI green");
    assert_eq!(status["run"]["number"], 1);
    let history = text(&agent.call("loop_history", json!({ "limit": 3 })));
    assert_eq!(history["pursuits"], json!([]));
    let reported = text(&agent.call(
        "loop_report",
        json!({ "status": "achieved", "summary": "CI is green.", "report": "# Done" }),
    ));
    assert_eq!(
        (reported["accepted"].as_bool(), reported["next"].as_str()),
        (Some(true), Some("stop"))
    );
    assert!(reported["message"]
        .as_str()
        .unwrap()
        .contains("End your turn"));
    let phase: String = fx
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT phase||'|'||verdict FROM runs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(phase, "settled|achieved");
    let events = fx.events.0.lock().unwrap().clone();
    assert!(
        events.contains(&"exec://loop-run-changed".to_string()),
        "{events:?}"
    );
}

#[test]
fn a_replayed_report_is_the_same_answer_and_a_different_one_is_a_tool_failure() {
    let fx = fixture();
    let (mut agent, _) = Agent::connect(&fx.hub, Some(&fx.token));
    agent.call(
        "loop_report",
        json!({ "status": "achieved", "summary": "Done." }),
    );
    let again = text(&agent.call(
        "loop_report",
        json!({ "status": "achieved", "summary": "Done." }),
    ));
    assert_eq!(again["alreadyReported"], true);
    let different = agent.call(
        "loop_report",
        json!({ "status": "blocked", "summary": "Hmm." }),
    );
    assert_eq!(different["isError"], true);
    assert!(different["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("already"));
}

#[test]
fn a_tokenless_agent_never_sees_a_loop_tool() {
    let fx = fixture();
    let (mut agent, welcome) = Agent::connect(&fx.hub, None);
    assert_eq!(welcome["t"], "welcome");
    agent.next += 1;
    agent.write(json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
    let listed = agent.read();
    let names: Vec<_> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_string())
        .collect();
    assert!(
        names.iter().all(|name| !name.starts_with("loop_")),
        "{names:?}"
    );
    let denied = agent.call(
        "loop_report",
        json!({ "status": "achieved", "summary": "Done." }),
    );
    assert_eq!(denied["isError"], true);
    let settled: String = fx
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT phase FROM runs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(settled, "running");
}

#[test]
fn closing_the_session_revokes_the_agent() {
    let fx = fixture();
    let (mut agent, _) = Agent::connect(&fx.hub, Some(&fx.token));
    fx.store
        .revoke_conversation_capability("conv-1", SystemClock.now_millis())
        .unwrap();
    let denied = agent.call("loop_status", json!({}));
    assert_eq!(denied["isError"], true);
    let (_, rejected) = Agent::connect(&fx.hub, Some(&fx.token));
    assert_eq!(
        rejected["t"], "rejected",
        "a revoked token cannot start a session either"
    );
}

#[path = "loops_input_tests.rs"]
mod input_tests;
#[path = "loops_scope_tests.rs"]
mod scope_tests;
