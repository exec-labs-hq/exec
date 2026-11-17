//! Exact relay runtime under a native vendor and an unrelated MCP sibling.
use super::*;
use exec_mcp_hub::{Principal, Provider, ToolCall};
use exec_mcp_protocol::tool::{Effect, Scope, ToolClass, ToolDescriptor, ToolOutcome, ToolOutput};
use serde_json::{json, Value};
struct ProofTools;
impl Provider for ProofTools {
    fn id(&self) -> &str {
        "terminal-proof"
    }
    fn catalog(&self) -> Vec<ToolDescriptor> {
        [
            "canvas_probe",
            "artifact_probe",
            "memory_probe",
            "orchestration_probe",
        ]
        .into_iter()
        .map(|name| ToolDescriptor {
            name: name.into(),
            title: None,
            description: "Fixture tool.".into(),
            input_schema: json!({"type":"object","properties":{}}),
            effect: Effect::Read,
            scope: name
                .starts_with("orchestration_")
                .then_some(Scope::OrchestrationMember),
            timeout_ms: Some(5000),
            max_in_flight: None,
            class: ToolClass::Call,
        })
        .collect()
    }
    fn call(&self, call: ToolCall) -> ToolOutcome {
        Ok(ToolOutput::from(
            json!({"native": matches!(call.principal, Principal::Terminal(_))}),
        ))
    }
}
#[test]
fn terminal_relay_child_fixture() {
    let Some(socket) = std::env::var_os("EXEC_NATIVE_RELAY_FIXTURE_SOCKET") else {
        return;
    };
    exec_mcp::relay(
        Some(std::path::Path::new(&socket)),
        std::io::stdin().lock(),
        std::io::stdout(),
    )
    .unwrap();
}
const PROBE: &str = r#"
import os,sys,json,subprocess,select,time
def probe():
    env=dict(os.environ,EXEC_NATIVE_RELAY_FIXTURE_SOCKET=socket)
    child=subprocess.Popen([exe,'--exact',helper,'--nocapture'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=env)
    counter=0
    def request(method,params):
        nonlocal counter
        counter+=1
        child.stdin.write((json.dumps(dict(jsonrpc='2.0',id=counter,method=method,params=params))+'\n').encode());child.stdin.flush()
        deadline=time.monotonic()+5
        line=b''
        while time.monotonic()<deadline:
            if not select.select([child.stdout],[],[],max(0,deadline-time.monotonic()))[0]:break
            byte=os.read(child.stdout.fileno(),1)
            if not byte:raise RuntimeError('relay ended')
            line+=byte
            if len(line)>65536:raise RuntimeError('oversized fixture line')
            if byte==b'\n':
                try:value=json.loads(line)
                except ValueError:value=None
                line=b''
                if isinstance(value,dict) and value.get('id')==counter:return value
        raise RuntimeError('relay timeout')
    try:
        request('initialize',dict(protocolVersion='2025-06-18'))
        listed=request('tools/list',{})
        calls=[request('tools/call',dict(name=name,arguments={})) for name in ['canvas_probe','artifact_probe','memory_probe']]
        return dict(tools=[tool['name'] for tool in listed['result']['tools']],calls=calls)
    finally:
        child.stdin.close()
        try:child.wait(timeout=3)
        except subprocess.TimeoutExpired:child.kill();child.wait(timeout=3)
"#;
#[test]
fn native_terminal_relay_authority_does_not_reach_unrelated_mcp_children() {
    let executable = std::env::current_exe().unwrap();
    let fixture = Fixture::new(|root| {
        let preamble = format!("exe={:?}\nsocket={:?}\nhelper='dispatch::pty_user_mcp::builtin_tests::relay_tests::terminal_relay_child_fixture'\n",executable.to_str().unwrap(),root.join("native-mcp.sock").to_str().unwrap());
        let probe = format!("{preamble}{PROBE}");
        format!("{probe}\ndirect=probe()\nsibling=subprocess.run([sys.executable,'-c',{}],capture_output=True,text=True,timeout=20,check=True)\nresult=dict(direct=direct,sibling=json.loads(sibling.stdout),token=bool(os.environ.get('EXEC_MCP_TOKEN')),canvas_only=bool(os.environ.get('EXEC_MCP_CANVAS_ONLY')))\nopen({:?},'w').write(json.dumps(result))\ntime.sleep(5)\n", serde_json::to_string(&(probe.clone()+"\nprint(json.dumps(probe()))\n")).unwrap(),root.join("receipt").to_str().unwrap())
    });
    let services = &fixture.daemon.services;
    services
        .mcp
        .registry()
        .register(Arc::new(ProofTools))
        .unwrap();
    let shutdown = crate::supervise::Shutdown::new();
    let listener = crate::mcp::spawn_with_relay(
        fixture._root.path().join("native-mcp.sock"),
        services.mcp.clone(),
        shutdown.clone(),
        Some(executable),
    )
    .unwrap();
    fixture.launch();
    let receipt = fixture.receipt();
    shutdown.request();
    listener.join().unwrap();
    let proof: Value = serde_json::from_str(&receipt).unwrap();
    assert_eq!(proof["token"], false);
    assert_eq!(proof["canvas_only"], false);
    let direct = proof["direct"]["tools"].as_array().unwrap();
    for name in ["canvas_probe", "artifact_probe", "memory_probe"] {
        assert!(direct.contains(&json!(name)), "{proof}");
    }
    assert!(!direct.contains(&json!("orchestration_probe")));
    for call in proof["direct"]["calls"].as_array().unwrap() {
        assert_eq!(
            call["result"]["structuredContent"]["native"], true,
            "{proof}"
        );
    }
    assert_eq!(proof["sibling"]["tools"], json!([]));
    for call in proof["sibling"]["calls"].as_array().unwrap() {
        assert_ne!(call["result"]["structuredContent"]["native"], true);
    }
}

#[path = "pty_droid_worker_tests.rs"]
mod droid_worker_tests;
