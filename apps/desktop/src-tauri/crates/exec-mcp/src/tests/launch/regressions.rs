use super::*;

#[test]
fn launch_regression_preinitialize_list_does_not_start_exec() {
    let rig = Rig::new();
    let mut agent = rig.agent(true);
    let reply = agent.ask(1, "tools/list", json!({}));
    assert_eq!(reply["result"]["tools"], json!([]));
    assert_eq!(rig.launches(), 0);
    rig.stop();
}

#[test]
fn launch_regression_timeout_keeps_other_tools_from_a_reachable_hub() {
    let rig = Rig::new();
    rig.start_hub();
    let mut auto = fast(Box::new(rig.launcher(false)));
    auto.wait = Duration::from_secs(1);
    let mut agent = Agent::launch_with(&rig.socket, external_mode(false), Some(auto));
    agent.initialize();
    let reply = agent.ask(1, "tools/list", json!({}));
    assert!(reply["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|tool| tool["name"] == "memory_retrieve"));
    rig.stop();
}

#[test]
fn launch_regression_daemon_without_native_session_waits_for_app() {
    let rig = Rig::new();
    rig.native_ready.store(false, Ordering::SeqCst);
    rig.start_hub();
    let mut agent = rig.agent(true);
    agent.initialize();
    let reply = agent.ask(1, "tools/call", call("canvas_list", json!({"n":9})));
    assert_eq!(reply["result"]["structuredContent"]["n"], 9);
    assert_eq!(rig.launches(), 1);
    rig.stop();
}

#[test]
fn launch_regression_ready_app_with_policy_filtered_catalog_is_not_started_again() {
    let rig = Rig::new();
    rig.start_hub();
    rig.exec
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .hub
        .registry()
        .register(canvas(Effect::Write))
        .unwrap();
    let auto = fast(Box::new(rig.launcher(false)));
    let mut agent = Agent::launch_with(&rig.socket, external_mode(true), Some(auto));
    agent.initialize();
    let reply = agent.ask(1, "tools/list", json!({}));
    let tools = reply["result"]["tools"].as_array().unwrap();
    assert!(tools.iter().any(|tool| tool["name"] == "memory_retrieve"));
    assert!(tools.iter().all(|tool| tool["name"] != "canvas_list"));
    assert_eq!(rig.launches(), 0);
    rig.stop();
}

#[test]
fn launch_regression_terminal_hub_refusal_never_starts_exec() {
    let rig = Rig::new();
    rig.native_ready.store(false, Ordering::SeqCst);
    rig.start_hub();
    let mode = admission::external_mode_with_secret(false, "invalid");
    let mut agent = Agent::launch_with(&rig.socket, mode, Some(fast(Box::new(rig.launcher(true)))));
    agent.initialize();
    let reply = agent.ask(1, "tools/call", call("canvas_list", json!({})));
    assert_eq!(reply["result"]["structuredContent"]["code"], "not_allowed");
    assert_eq!(rig.launches(), 0);
    rig.stop();
}

#[test]
fn launch_regression_pending_native_session_reports_list_unavailable() {
    struct DisconnectsAfterLaunch {
        socket: PathBuf,
        hub: Arc<Mutex<Option<FakeExec>>>,
    }

    impl AppLauncher for DisconnectsAfterLaunch {
        fn authorize_cold_start(&mut self, _: &RelayMode, _: Instant) -> bool {
            panic!("the reachable hub already confirmed the saved grant");
        }
        fn launch(&mut self, _: Instant) -> bool {
            // Only a fresh pending-native proof can get this far. Every later
            // poll must see an unreachable socket.
            self.hub.lock().unwrap().take().unwrap().stop(&self.socket);
            true
        }
    }

    let rig = Rig::new();
    rig.native_ready.store(false, Ordering::SeqCst);
    rig.start_hub();
    let auto = fast(Box::new(DisconnectsAfterLaunch {
        socket: rig.socket.clone(),
        hub: rig.exec.clone(),
    }));
    let mut agent = Agent::launch_with(&rig.socket, external_mode(false), Some(auto));
    agent.initialize();
    let reply = agent.ask(1, "tools/list", json!({}));
    assert_eq!(
        reply["error"]["code"],
        exec_mcp_protocol::jsonrpc::code::UNAVAILABLE
    );
    assert!(reply["error"]["message"]
        .as_str()
        .unwrap()
        .contains("sign in"));
    rig.stop();
}

#[test]
fn launch_regression_terminal_refusal_preserves_its_message_for_listing() {
    let rig = Rig::new();
    rig.native_ready.store(false, Ordering::SeqCst);
    rig.start_hub();
    let mode = admission::external_mode_with_secret(false, "invalid");
    let mut agent = Agent::launch_with(&rig.socket, mode, Some(fast(Box::new(rig.launcher(true)))));
    agent.initialize();
    let reply = agent.ask(1, "tools/list", json!({}));
    assert_eq!(
        reply["error"]["code"],
        exec_mcp_protocol::jsonrpc::code::UNAVAILABLE
    );
    assert!(reply["error"]["message"]
        .as_str()
        .unwrap()
        .contains("no longer active"));
    assert_eq!(rig.launches(), 0);
    rig.stop();
}
