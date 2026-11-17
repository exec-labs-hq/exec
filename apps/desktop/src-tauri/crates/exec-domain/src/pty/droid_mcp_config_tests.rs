//! Native Droid launches must discover the command-only Exec server.
use std::{fs, path::Path, sync::Arc};

use serde_json::{json, Value};

use crate::pty::browser_mcp_config::write_droid_config;
use crate::pty::browser_mcp_fs::Directory;

fn config(root: &Path) -> std::path::PathBuf {
    root.join(".factory/mcp.json")
}

fn save(root: &Path, value: &Value) -> Vec<u8> {
    fs::create_dir_all(root.join(".factory")).unwrap();
    let bytes = serde_json::to_vec(value).unwrap();
    fs::write(config(root), &bytes).unwrap();
    bytes
}

fn expected() -> Value {
    json!({"type":"stdio","command":"exec-mcp","args":[]})
}

#[test]
fn droid_is_recognized_for_builtin_mcp_startup() {
    assert!(crate::pty::browser_mcp::detect_agent(Path::new("/bin/droid")).is_some());
}

#[test]
fn droid_registration_preserves_approved_and_unrelated_servers() {
    let root = tempfile::tempdir().unwrap();
    let previous = json!({"metadata":{"keep":true},"mcpServers":{
        "exec":{"command":"approved-relay","args":["--connection","approved"]},
        "exec-browser":{"command":"person-owned"},
        "other":{"type":"http","url":"https://example.test/mcp","disabled":true}
    }});
    save(root.path(), &previous);

    write_droid_config(root.path()).unwrap();

    let current: Value = serde_json::from_slice(&fs::read(config(root.path())).unwrap()).unwrap();
    assert_eq!(current["mcpServers"]["exec-native"], expected());
    for name in ["exec", "exec-browser", "other"] {
        assert_eq!(current["mcpServers"][name], previous["mcpServers"][name]);
    }
    assert_eq!(current["metadata"], previous["metadata"]);
    assert!(!root.path().join(".cursor").exists());
}

#[test]
fn droid_registration_creates_only_the_command_and_is_byte_preserving_on_repeat() {
    let root = tempfile::tempdir().unwrap();
    write_droid_config(root.path()).unwrap();
    let bytes = fs::read(config(root.path())).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&bytes).unwrap(),
        json!({"mcpServers":{"exec-native":expected()}})
    );
    write_droid_config(root.path()).unwrap();
    assert_eq!(fs::read(config(root.path())).unwrap(), bytes);
    assert_eq!(
        fs::read_dir(root.path().join(".factory")).unwrap().count(),
        1
    );
}

#[test]
fn droid_registration_never_overwrites_a_colliding_native_entry() {
    for entry in [
        json!({"command":"person-owned"}),
        json!({"type":"stdio","command":"exec-mcp","args":["--connection","approved"]}),
        json!({"type":"stdio","command":"exec-mcp","args":[],"disabled":true}),
    ] {
        let root = tempfile::tempdir().unwrap();
        let bytes = save(root.path(), &json!({"mcpServers":{"exec-native":entry}}));
        assert!(write_droid_config(root.path()).is_err());
        assert_eq!(fs::read(config(root.path())).unwrap(), bytes);
    }
}

#[test]
fn droid_registration_preserves_malformed_or_oversized_configuration() {
    for bytes in [
        b"not json".to_vec(),
        b"[]".to_vec(),
        b"{\"mcpServers\":null}".to_vec(),
        b"{\"mcpServers\":[]}".to_vec(),
        vec![b' '; 1_048_577],
    ] {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join(".factory")).unwrap();
        fs::write(config(root.path()), &bytes).unwrap();
        assert!(write_droid_config(root.path()).is_err());
        assert_eq!(fs::read(config(root.path())).unwrap(), bytes);
    }
}

#[test]
fn droid_registration_refuses_serialized_growth_past_the_read_limit() {
    let root = tempfile::tempdir().unwrap();
    let bytes = save(
        root.path(),
        &json!({"padding":"x".repeat(1_048_476),"mcpServers":{}}),
    );
    assert!(bytes.len() <= 1_048_576);
    assert!(write_droid_config(root.path()).is_err());
    assert_eq!(fs::read(config(root.path())).unwrap(), bytes);
    assert_eq!(
        fs::read_dir(root.path().join(".factory")).unwrap().count(),
        1
    );
}

#[cfg(unix)]
#[test]
fn droid_registration_preserves_file_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    save(root.path(), &json!({"mcpServers":{}}));
    fs::set_permissions(config(root.path()), fs::Permissions::from_mode(0o640)).unwrap();
    write_droid_config(root.path()).unwrap();
    assert_eq!(
        fs::metadata(config(root.path()))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o640
    );
}

#[cfg(unix)]
#[test]
fn droid_registration_refuses_symlinked_directory_and_file_targets() {
    use std::os::unix::fs::symlink;
    for directory_link in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let original = b"{\"mcpServers\":{}}";
        fs::write(target.path().join("mcp.json"), original).unwrap();
        if directory_link {
            symlink(target.path(), root.path().join(".factory")).unwrap();
        } else {
            fs::create_dir(root.path().join(".factory")).unwrap();
            symlink(target.path().join("mcp.json"), config(root.path())).unwrap();
        }
        assert!(write_droid_config(root.path()).is_err());
        assert_eq!(fs::read(target.path().join("mcp.json")).unwrap(), original);
    }
}

#[test]
fn droid_registration_serializes_concurrent_writers_without_losing_servers() {
    let root = Arc::new(tempfile::tempdir().unwrap());
    save(
        root.path(),
        &json!({"mcpServers":{"other":{"command":"keep"}}}),
    );
    let writers: Vec<_> = (0..8)
        .map(|_| {
            let root = root.clone();
            std::thread::spawn(move || write_droid_config(root.path()))
        })
        .collect();
    for writer in writers {
        writer.join().unwrap().unwrap();
    }
    let value: Value = serde_json::from_slice(&fs::read(config(root.path())).unwrap()).unwrap();
    assert_eq!(value["mcpServers"]["other"]["command"], "keep");
    assert_eq!(value["mcpServers"]["exec-native"], expected());
}

#[test]
fn droid_registration_bounds_lock_waiting() {
    let root = tempfile::tempdir().unwrap();
    let holder = Directory::open_droid(root.path()).unwrap();
    holder.try_lock().unwrap();
    let started = std::time::Instant::now();
    assert!(write_droid_config(root.path()).is_err());
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
    drop(holder);
    write_droid_config(root.path()).unwrap();
}
