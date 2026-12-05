//! Starting Exec for Canvas tools: the stub against a hub that comes up, or never does.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_mcp_hub::{
    CapabilityAuthority, ConversationScope, ExternalScope, Hub, Provider, ToolCall,
};
use exec_mcp_protocol::external::{ExternalPolicy, ExternalRequest, APP_PROVIDER_ID};
use exec_mcp_protocol::tool::{Effect, ToolClass, ToolDescriptor, ToolOutcome};
use serde_json::{json, Value};

use super::{call, socket_path, Agent, FakeExec};
use crate::auto_launch::{AppLauncher, AutoLaunch};
use crate::external::{CredentialFailure, CredentialStore, ExternalArgs, ExternalMode};
use crate::mode::RelayMode;

mod admission;
use admission::{external_mode, start_external_hub};

struct TestTool {
    provider: &'static str,
    name: &'static str,
    effect: Effect,
}
impl Provider for TestTool {
    fn id(&self) -> &str {
        self.provider
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        vec![ToolDescriptor {
            name: self.name.into(),
            title: None,
            description: "Answers.".into(),
            input_schema: json!({ "type": "object" }),
            effect: self.effect,
            scope: None,
            timeout_ms: Some(5_000),
            max_in_flight: None,
            class: ToolClass::Call,
        }]
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        Ok(call.arguments.into())
    }
}

fn canvas(effect: Effect) -> Arc<TestTool> {
    Arc::new(TestTool {
        provider: APP_PROVIDER_ID,
        name: "canvas_list",
        effect,
    })
}

/// Opening Exec, as far as the hub can tell: it starts if it was not running, and
/// registers its Canvas tools (a moment later, as the app does).
struct OpensExec {
    socket: PathBuf,
    exec: Arc<Mutex<Option<FakeExec>>>,
    launches: Arc<AtomicUsize>,
    registers_canvas: bool,
    native_ready: Arc<AtomicBool>,
}

impl AppLauncher for OpensExec {
    fn authorize_cold_start(&mut self, _: &RelayMode, _: Instant) -> bool {
        true
    }

    fn launch(&mut self, _: Instant) -> bool {
        self.launches.fetch_add(1, Ordering::SeqCst);
        let mut slot = self.exec.lock().unwrap();
        let running =
            slot.get_or_insert_with(|| start_external_hub(&self.socket, self.native_ready.clone()));
        if self.registers_canvas {
            running
                .hub
                .registry()
                .register(canvas(Effect::Read))
                .unwrap();
        }
        self.native_ready.store(true, Ordering::SeqCst);
        true
    }
}

struct Rig {
    socket: PathBuf,
    exec: Arc<Mutex<Option<FakeExec>>>,
    launches: Arc<AtomicUsize>,
    native_ready: Arc<AtomicBool>,
}

impl Rig {
    fn new() -> Self {
        Self {
            socket: socket_path(),
            exec: Arc::new(Mutex::new(None)),
            launches: Arc::new(AtomicUsize::new(0)),
            native_ready: Arc::new(AtomicBool::new(true)),
        }
    }

    fn agent(&self, registers_canvas: bool) -> Agent {
        Agent::launch_with(
            &self.socket,
            external_mode(false),
            Some(fast(Box::new(self.launcher(registers_canvas)))),
        )
    }

    fn launcher(&self, registers_canvas: bool) -> OpensExec {
        OpensExec {
            socket: self.socket.clone(),
            exec: self.exec.clone(),
            launches: self.launches.clone(),
            registers_canvas,
            native_ready: self.native_ready.clone(),
        }
    }

    fn start_hub(&self) {
        *self.exec.lock().unwrap() =
            Some(start_external_hub(&self.socket, self.native_ready.clone()));
    }

    fn launches(&self) -> usize {
        self.launches.load(Ordering::SeqCst)
    }

    fn stop(self) {
        if let Some(exec) = self.exec.lock().unwrap().take() {
            exec.stop(&self.socket);
        }
    }
}

fn fast(launcher: Box<dyn AppLauncher>) -> AutoLaunch {
    let mut auto = AutoLaunch::new(launcher);
    auto.wait = Duration::from_secs(5);
    auto.poll = Duration::from_millis(20);
    auto
}

impl Agent {
    /// The reply to request `id`, skipping notifications such as `tools/list_changed`.
    fn reply(&mut self, id: u64) -> Value {
        loop {
            let message = self.receive();
            if message["id"] == id {
                return message;
            }
        }
    }

    fn ask(&mut self, id: u64, method: &str, params: Value) -> Value {
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}));
        self.reply(id)
    }
}

#[test]
fn a_canvas_call_starts_exec_and_is_served_once_its_tools_appear() {
    let rig = Rig::new();
    let mut agent = rig.agent(true);
    agent.initialize();
    let reply = agent.ask(1, "tools/call", call("canvas_list", json!({"n": 7})));
    assert_eq!(reply["result"]["structuredContent"]["n"], 7);
    assert_eq!(rig.launches(), 1);
    rig.stop();
}

#[test]
fn a_running_exec_that_has_not_registered_canvas_yet_is_waited_for_not_restarted_twice() {
    let rig = Rig::new();
    rig.start_hub();
    let mut agent = rig.agent(true);
    agent.initialize();
    for id in 1..=3 {
        let reply = agent.ask(id, "tools/call", call("canvas_list", json!({"n": id})));
        assert_eq!(reply["result"]["structuredContent"]["n"], id);
    }
    assert_eq!(rig.launches(), 1);
    rig.stop();
}

#[test]
fn when_canvas_is_already_available_exec_is_not_started() {
    let rig = Rig::new();
    rig.start_hub();
    rig.exec
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .hub
        .registry()
        .register(canvas(Effect::Read))
        .unwrap();
    let mut agent = rig.agent(true);
    agent.initialize();
    let reply = agent.ask(1, "tools/call", call("canvas_list", json!({"n": 1})));
    assert_eq!(reply["result"]["structuredContent"]["n"], 1);
    assert_eq!(rig.launches(), 0);
    rig.stop();
}

#[test]
fn listing_tools_starts_exec_so_the_agent_can_see_the_canvas_tools() {
    let rig = Rig::new();
    let mut agent = rig.agent(true);
    agent.initialize();
    let listed = agent.ask(1, "tools/list", json!({}));
    let names: Vec<_> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_owned())
        .collect();
    assert!(names.contains(&"canvas_list".to_owned()), "{names:?}");
    assert_eq!(rig.launches(), 1);
    rig.stop();
}

#[test]
fn a_tool_that_is_not_canvas_never_starts_exec() {
    let rig = Rig::new();
    let mut agent = rig.agent(true);
    agent.initialize();
    let reply = agent.ask(1, "tools/call", call("echo_now", json!({})));
    assert_eq!(
        reply["result"]["structuredContent"]["code"],
        "exec_unavailable"
    );
    assert_eq!(rig.launches(), 0);
    rig.stop();
}

#[test]
fn if_exec_never_gets_ready_the_agent_hears_it_is_starting_and_later_calls_do_not_stall() {
    let rig = Rig::new();
    let mut auto = fast(Box::new(rig.launcher(false)));
    auto.wait = Duration::from_millis(400);
    let mut agent = Agent::launch_with(&rig.socket, external_mode(false), Some(auto));
    agent.initialize();

    let first = agent.ask(1, "tools/call", call("canvas_list", json!({})));
    assert_eq!(first["result"]["isError"], true);
    assert_eq!(
        first["result"]["structuredContent"]["code"],
        "provider_unavailable"
    );
    assert_eq!(first["result"]["structuredContent"]["retryable"], true);

    let second = agent.ask(2, "tools/call", call("canvas_list", json!({})));
    assert_eq!(
        second["result"]["structuredContent"]["code"],
        "provider_unavailable"
    );
    assert_eq!(rig.launches(), 1);
    rig.stop();
}

mod regressions;
