//! A real NDJSON Host process used by managed delivery regression tests.
use exec_domain::harness_host::bridge::{
    EventObserver, HarnessHostBridge, HarnessHostLaunchConfig, ObserveError,
};
use exec_domain::harness_host::protocol::{
    HarnessContentRequest, HarnessContentResponse, HarnessEventEnvelope, HarnessFailure,
    HARNESS_PROTOCOL_VERSION,
};
use exec_domain::operation::process::ChildProcessRegistry;
use exec_domain::store::ledger::QuarantineDiagnostic;
use std::sync::Arc;

struct ResponseOnly;
impl EventObserver for ResponseOnly {
    fn observe(&self, _: HarnessEventEnvelope) -> Result<(), ObserveError> {
        panic!("the delivery fixture emits responses only")
    }
    fn reject(&self, reason: String) {
        panic!("invalid delivery fixture frame: {reason}")
    }
    fn quarantine(
        &self,
        _: &str,
        _: Option<&str>,
        _: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        panic!("the delivery fixture never quarantines")
    }
    fn fail_turn(
        &self,
        _: &str,
        _: Option<&str>,
        _: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        panic!("the delivery fixture never fails a turn")
    }
    fn begin_reconcile_turn(&self, _: &str, _: &str) -> Result<bool, ObserveError> {
        panic!("the delivery fixture never reconciles")
    }
    fn finish_reconcile_turn(
        &self,
        _: &str,
        _: &str,
        _: bool,
        _: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        panic!("the delivery fixture never reconciles")
    }
    fn disconnected(&self) {}
    fn epoch_failed(&self, _: Vec<(String, String)>, _: &'static str) {
        panic!("the delivery fixture has no active turns")
    }
    fn content_request(
        &self,
        _: HarnessContentRequest,
    ) -> Result<HarnessContentResponse, HarnessFailure> {
        panic!("the delivery fixture never requests content")
    }
}

const HOST: &str = r##"#!/usr/bin/env node
const fs = require('node:fs');
const rl = require('node:readline').createInterface({ input: process.stdin });
const active = new Map(), scopes = new Map();
const send = o => console.log(JSON.stringify(o));
const response = (m, payload) => send({ t: 'response', id: m.id, ok: true, payload });
rl.on('line', line => {
  const m = JSON.parse(line), p = m.payload;
  if (m.t === 'hello') return send({ t: 'ready', v: __PROTOCOL__, hostVersion: 'fixture', packs: [] });
  if (m.t === 'shutdown') return process.exit(0);
  if (m.t !== 'request') return process.exit(2);
  fs.appendFileSync('requests.jsonl', JSON.stringify(p) + '\n');
  if (p.op === 'session.create' || p.op === 'session.resume') {
    scopes.set(p.sessionId, p.mcpToken ?? null);
    return response(m, {
    op: 'session.ready', reused: false,
    binding: { sessionId: p.sessionId, threadId: p.threadId, harnessId: p.harnessId,
      nativeSessionId: 'native-fixture', modelId: 'gpt-5-codex', worktreePath: p.worktreePath,
      adapterVersion: 'fixture/1', bindingGeneration: 1, phase: 'ready' },
    capabilities: { authentication: 'both', modelSelection: 'new_session', commandDiscovery: 'dynamic',
      executableCommands: true, approvals: 'native_interactive', persistentSessions: true,
      interrupt: true, questions: true, pluginsOrExtensions: true,
      terminalAssistantContract: 'required', nativeReconciliation: 'full' }, models: [], commands: []
  });
  }
  if (p.op === 'session.interrupt' || p.op === 'session.close') {
    active.delete(p.sessionId);
    if (p.op === 'session.close') scopes.delete(p.sessionId);
    return response(m, { op: 'acknowledged', sessionId: p.sessionId });
  }
  if (p.op === 'session.send') {
    active.set(p.sessionId, p.execTurnId);
    fs.appendFileSync('sends.jsonl', JSON.stringify({ ...p, scopeToken: scopes.get(p.sessionId) ?? null }) + '\n');
    return response(m, { op: 'acknowledged', sessionId: p.sessionId });
  }
  if (p.op === 'session.inject') {
    fs.appendFileSync('injects.jsonl', JSON.stringify(p) + '\n');
    const injected = p.expectedTurnId === active.get(p.sessionId);
    return response(m, { op: 'session.injected', sessionId: p.sessionId, injected,
      delivered: injected, ...(injected ? {} : { reason: 'turn_mismatch' }) });
  }
  process.exit(2);
});
"##;

pub(super) struct Host {
    pub(super) bridge: Arc<HarnessHostBridge>,
    pub(super) home: tempfile::TempDir,
}

impl Host {
    pub(super) fn new() -> Self {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let source = HOST.replace("__PROTOCOL__", &HARNESS_PROTOCOL_VERSION.to_string());
        for name in ["node_modules/.bin/tsx", "dist/harness-host/main.js"] {
            let path = home.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, &source).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let bridge = Arc::new(
            HarnessHostBridge::spawn(
                home.path(),
                ChildProcessRegistry::new(),
                Arc::new(ResponseOnly),
                HarnessHostLaunchConfig::default(),
            )
            .unwrap(),
        );
        Self { bridge, home }
    }

    pub(super) fn requests(&self, name: &str) -> Vec<serde_json::Value> {
        std::fs::read_to_string(self.home.path().join(name))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.bridge.shutdown();
    }
}
