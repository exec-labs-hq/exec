//! Droid's interactive controller starts one same-vendor stream-jsonrpc worker.
use super::*;

#[test]
fn droid_verified_worker_receives_tools_and_never_revives_after_exit() {
    let executable = std::env::current_exe().unwrap();
    let fixture = Fixture::new(|root| {
        let preamble = format!("exe={:?}\nsocket={:?}\nhelper='dispatch::pty_user_mcp::builtin_tests::relay_tests::terminal_relay_child_fixture'\n", executable.to_str().unwrap(),root.join("native-mcp.sock").to_str().unwrap());
        let worker = format!(
            "{preamble}{PROBE}\nprint(json.dumps(probe()),flush=True)\nsys.stdin.readline()\n"
        );
        std::fs::write(root.join("checkout/exec"), worker).unwrap();
        format!(
            r#"import os,sys,json,subprocess,time,pathlib
def publish(path,value):
    temporary=path+'.tmp';pathlib.Path(temporary).write_text(value);os.replace(temporary,path)
args=[sys.executable,'exec','--input-format','stream-jsonrpc','--output-format','stream-jsonrpc']
wrong=subprocess.run([sys.executable,'exec','--input-format','json','--output-format','stream-jsonrpc'],input='done\n',capture_output=True,text=True,timeout=20,check=True)
worker=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
correct=json.loads(worker.stdout.readline())
publish({receipt:?},json.dumps(dict(wrong=json.loads(wrong.stdout),correct=correct,worker=worker.pid)))
while not pathlib.Path({exit:?}).exists():time.sleep(.01)
worker.communicate('done\n',timeout=5)
replacement=subprocess.run(args,input='done\n',capture_output=True,text=True,timeout=20,check=True)
publish({replacement:?},replacement.stdout)
time.sleep(30)
"#,
            receipt = root.join("receipt").to_str().unwrap(),
            exit = root.join("allow-exit").to_str().unwrap(),
            replacement = root.join("replacement").to_str().unwrap()
        )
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
    let proof: Value = serde_json::from_str(&fixture.receipt()).unwrap();
    let worker = proof["worker"].as_u64().unwrap() as u32;
    let scope = services.ptys.tool_grants().for_process(worker);
    std::fs::write(fixture._root.path().join("allow-exit"), "exit").unwrap();
    let replacement = fixture._root.path().join("replacement");
    let until = Instant::now() + Duration::from_secs(10);
    while !replacement.is_file() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(10));
    }
    let replacement: Value = serde_json::from_slice(&std::fs::read(replacement).unwrap()).unwrap();
    let exited_is_denied = scope
        .as_ref()
        .is_some_and(|scope| !services.ptys.tool_grants().valid(scope));
    shutdown.request();
    listener.join().unwrap();
    assert_eq!(
        proof["wrong"]["tools"],
        json!([]),
        "wrong vendor worker role"
    );
    assert!(
        scope.is_some(),
        "qualified Droid worker must have native process authority: {proof}"
    );
    for name in ["canvas_probe", "artifact_probe", "memory_probe"] {
        assert!(
            proof["correct"]["tools"]
                .as_array()
                .unwrap()
                .contains(&json!(name)),
            "{proof}"
        );
    }
    assert!(
        exited_is_denied,
        "retained controller cannot preserve an exited worker's authority"
    );
    assert_eq!(
        replacement["tools"],
        json!([]),
        "a new worker cannot revive an admitted session"
    );
}
