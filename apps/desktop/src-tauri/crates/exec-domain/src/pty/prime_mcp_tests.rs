use super::shutdown::{CLOSE_ID, MAX_FRAME};
use super::*;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::{symlink, PermissionsExt};
use std::os::unix::net::UnixListener;
use std::time::Instant;

fn expected() -> Value {
    json!({"type":"stdio","command":"/bin/true","env":{
        "EXEC_MCP_TOKEN":{"env":"EXEC_MCP_TOKEN"},
        "EXEC_MCP_SOCKET":{"env":"EXEC_MCP_SOCKET"}}})
}

fn root() -> TempDir {
    tempfile::Builder::new()
        .prefix("exec-prime-test-")
        .tempdir_in("/tmp")
        .unwrap()
}

fn save(root: &Path, value: &Value) -> Vec<u8> {
    let bytes = serde_json::to_vec(value).unwrap();
    fs::write(root.join("settings.json"), &bytes).unwrap();
    bytes
}

fn environment(root: &Path) -> BTreeMap<String, String> {
    BTreeMap::from([(ROOT_ENV.into(), root.to_string_lossy().into_owned())])
}

fn vendor(root: &Path, behavior: &str) -> PathBuf {
    let program = root.join("fixture-prime");
    let source = format!(
        r##"#!/usr/bin/python3
import os,sys,json,pathlib
p=pathlib.Path(os.environ['PRIME_AGENT_CODING_AGENT_DIR'])
(p/'invoked.json').write_text(json.dumps(sys.argv[1:]))
if {behavior:?} == 'fail':sys.exit(1)
f=p/'settings.json'
d=json.loads(f.read_text()) if f.exists() else {{}}
if 'mcpServers' in d and d['mcpServers'] is None:sys.exit(1)
servers=d.get('mcpServers') or {{}}
if 'exec-native' in servers:sys.exit(2)
servers['exec-native']={{'type':'stdio','command':sys.argv[-1],'env':{{'EXEC_MCP_TOKEN':{{'env':'EXEC_MCP_TOKEN'}},'EXEC_MCP_SOCKET':{{'env':'EXEC_MCP_SOCKET'}}}}}}
if {behavior:?} == 'wrong':servers['exec-native']['env']={{}}
d['mcpServers']=servers
f.write_text(json.dumps(d))
"##
    );
    fs::write(&program, source).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
    program
}

#[test]
fn preparation_registers_only_variable_references_and_preserves_other_settings() {
    let root = root();
    save(
        root.path(),
        &json!({"model":"keep","mcpServers":{"other":{"command":"keep"}}}),
    );
    let program = vendor(root.path(), "correct");
    let first =
        prepare_with_environment(&program, Path::new("/bin/true"), &environment(root.path()))
            .unwrap();
    let socket = first.socket_path().to_owned();
    assert!(socket.as_os_str().len() <= 100);
    let value: Value =
        serde_json::from_slice(&fs::read(root.path().join("settings.json")).unwrap()).unwrap();
    assert_eq!(value["model"], "keep");
    assert_eq!(value["mcpServers"]["other"]["command"], "keep");
    assert_eq!(value["mcpServers"]["exec-native"], expected());
    assert!(!root.path().join("invoked.json").exists());
    let second =
        prepare_with_environment(&program, Path::new("/bin/true"), &environment(root.path()))
            .unwrap();
    assert_ne!(first.socket_path(), second.socket_path());
    drop(first);
    assert!(!socket.parent().unwrap().exists());
}

#[test]
fn an_exact_existing_registration_is_not_rewritten_or_probed() {
    for with_args in [false, true] {
        let root = root();
        let mut entry = expected();
        if with_args {
            entry["args"] = json!([]);
        }
        let bytes = save(root.path(), &json!({"mcpServers":{"exec-native":entry}}));
        let program = vendor(root.path(), "fail");
        let _guard =
            prepare_with_environment(&program, Path::new("/bin/true"), &environment(root.path()))
                .unwrap();
        assert_eq!(fs::read(root.path().join("settings.json")).unwrap(), bytes);
        assert!(!root.path().join("invoked.json").exists());
    }
}

#[test]
fn colliding_registration_is_preserved_without_executing_the_vendor() {
    for entry in [
        json!({"command":"other"}),
        json!({"env":{"EXEC_MCP_TOKEN":"secret"}}),
        {
            let mut entry = expected();
            entry["disabled"] = json!(true);
            entry
        },
    ] {
        let root = root();
        let bytes = save(root.path(), &json!({"mcpServers":{"exec-native":entry}}));
        let program = vendor(root.path(), "correct");
        assert!(prepare_with_environment(
            &program,
            Path::new("/bin/true"),
            &environment(root.path())
        )
        .is_err());
        assert_eq!(fs::read(root.path().join("settings.json")).unwrap(), bytes);
        assert!(!root.path().join("invoked.json").exists());
    }
}

#[test]
fn malformed_oversized_and_symlinked_settings_are_not_read_as_absence() {
    for bytes in [
        b"broken".to_vec(),
        b"[]".to_vec(),
        b"{\"mcpServers\":[]}".to_vec(),
        vec![b' '; MAX_BYTES as usize + 1],
    ] {
        let root = root();
        fs::write(root.path().join("settings.json"), &bytes).unwrap();
        assert!(registration(root.path(), &expected()).is_err());
        assert_eq!(fs::read(root.path().join("settings.json")).unwrap(), bytes);
    }
    let root = root();
    fs::write(root.path().join("target"), b"{}").unwrap();
    symlink(
        root.path().join("target"),
        root.path().join("settings.json"),
    )
    .unwrap();
    assert!(registration(root.path(), &expected()).is_err());
}

#[test]
fn native_registration_does_not_run_a_vendor_settings_writer() {
    for behavior in ["fail", "wrong"] {
        let root = root();
        let program = vendor(root.path(), behavior);
        let owner =
            prepare_with_environment(&program, Path::new("/bin/true"), &environment(root.path()))
                .unwrap();
        assert!(registration(root.path(), &expected()).unwrap());
        assert!(!root.path().join("invoked.json").exists());
        drop(owner);
    }
}

fn hello(version: u8) -> Vec<u8> {
    let mut bytes = serde_json::to_vec(&json!({"type":"daemon_hello","protocol":{
        "name":"prime-agent.daemon","version":version}}))
    .unwrap();
    bytes.push(b'\n');
    bytes
}

#[test]
fn cleanup_sends_only_shutdown_to_the_exact_private_protocol7_socket() {
    let root = root();
    let socket = root.path().join("daemon.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    let worker = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream.write_all(&hello(7)).unwrap();
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let request: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(request["command"], json!({"type":"shutdown","force":false}));
        assert_eq!(request["protocol"]["version"], 7);
        writeln!(
            reader.get_mut(),
            "{}",
            json!({"type":"response","id":CLOSE_ID,
            "command":"shutdown","success":true})
        )
        .unwrap();
    });
    assert!(shutdown_private(&socket, Duration::from_millis(100)).is_err());
    worker.join().unwrap();
}

#[test]
fn cleanup_refuses_an_unknown_protocol_without_sending_a_command() {
    let root = root();
    let socket = root.path().join("daemon.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    let worker = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream.write_all(&hello(8)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        assert_eq!(stream.read(&mut [0u8; 1]).unwrap(), 0);
    });
    assert!(shutdown_private(&socket, Duration::from_secs(1)).is_err());
    worker.join().unwrap();
}

#[test]
fn cleanup_requires_an_exact_successful_acknowledgement() {
    for reply in [
        json!({"type":"response","id":"other","command":"shutdown","success":true}),
        json!({"type":"response","id":CLOSE_ID,"command":"kill","success":true}),
        json!({"type":"response","id":CLOSE_ID,"command":"shutdown","success":false}),
    ] {
        let root = root();
        let socket = root.path().join("daemon.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.write_all(&hello(7)).unwrap();
            let mut reader = BufReader::new(stream);
            reader.read_line(&mut String::new()).unwrap();
            writeln!(reader.get_mut(), "{reply}").unwrap();
        });
        assert!(shutdown_private(&socket, Duration::from_secs(1)).is_err());
        worker.join().unwrap();
    }
}

#[test]
fn cleanup_bounds_unresponsive_and_oversized_peers() {
    for oversized in [false, true] {
        let root = root();
        let socket = root.path().join("daemon.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            if oversized {
                let _ = stream.write_all(&vec![b'x'; MAX_FRAME + 1]);
            } else {
                std::thread::sleep(Duration::from_millis(150));
            }
        });
        let started = Instant::now();
        assert!(shutdown_private(&socket, Duration::from_millis(50)).is_err());
        assert!(started.elapsed() < Duration::from_secs(1));
        worker.join().unwrap();
    }
}

#[test]
fn uncertain_cleanup_preserves_the_private_endpoint() {
    let directory = root();
    let path = directory.path().to_owned();
    let socket = directory.path().join("daemon.sock");
    fs::write(&socket, b"not a socket").unwrap();
    drop(PrimeMcp {
        directory: Some(directory),
        socket,
        closing: shutdown::OwnedProcesses::default(),
    });
    assert!(path.join("daemon.sock").exists());
    fs::remove_dir_all(path).unwrap();
}

#[path = "prime_mcp_config_tests.rs"]
mod config_tests;
