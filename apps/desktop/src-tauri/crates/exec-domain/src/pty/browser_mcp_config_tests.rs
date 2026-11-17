use std::fs;
use std::path::PathBuf;

use serde_json::json;

use super::browser_mcp_config::write_cursor_config;
use super::browser_mcp_fs::Directory;

#[path = "droid_mcp_config_tests.rs"]
mod droid_mcp_config_tests;

fn scratch(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("exec-cursor-mcp-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root
}

#[test]
fn configuration_merge_preserves_existing_servers() {
    let root = scratch("merge");
    fs::create_dir(root.join(".cursor")).unwrap();
    fs::write(
        root.join(".cursor/mcp.json"),
        serde_json::to_vec(&json!({ "mcpServers": { "other": { "command": "other-mcp" } } }))
            .unwrap(),
    )
    .unwrap();

    write_cursor_config(&root).unwrap();

    let value: serde_json::Value =
        serde_json::from_slice(&fs::read(root.join(".cursor/mcp.json")).unwrap()).unwrap();
    assert_eq!(value["mcpServers"]["other"]["command"], "other-mcp");
    assert_eq!(value["mcpServers"]["exec"]["command"], "exec-mcp");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn conflicting_server_is_not_overwritten() {
    let root = scratch("conflict");
    fs::create_dir(root.join(".cursor")).unwrap();
    let path = root.join(".cursor/mcp.json");
    let original = br#"{"mcpServers":{"exec":{"command":"other"}}}"#;
    fs::write(&path, original).unwrap();

    assert!(write_cursor_config(&root).is_err());
    assert_eq!(fs::read(&path).unwrap(), original);
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn configuration_merge_preserves_existing_mode() {
    use std::os::unix::fs::PermissionsExt;

    let root = scratch("mode");
    fs::create_dir(root.join(".cursor")).unwrap();
    let path = root.join(".cursor/mcp.json");
    fs::write(&path, br#"{"mcpServers":{}}"#).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();

    write_cursor_config(&root).unwrap();

    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[test]
fn configuration_refuses_a_symbolic_link() {
    use std::os::unix::fs::symlink;

    let root = scratch("symlink");
    fs::create_dir(root.join(".cursor")).unwrap();
    let target = root.join("target.json");
    let original = br#"{"mcpServers":{}}"#;
    fs::write(&target, original).unwrap();
    symlink(&target, root.join(".cursor/mcp.json")).unwrap();

    assert!(write_cursor_config(&root).is_err());
    assert_eq!(fs::read(&target).unwrap(), original);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn only_the_legacy_entry_exec_wrote_is_removed() {
    let root = scratch("legacy");
    fs::create_dir(root.join(".cursor")).unwrap();
    let path = root.join(".cursor/mcp.json");
    fs::write(
        &path,
        br#"{"mcpServers":{"exec-browser":{"command":"exec-browser-mcp"}}}"#,
    )
    .unwrap();
    write_cursor_config(&root).unwrap();
    let value: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert!(value["mcpServers"].get("exec-browser").is_none());
    assert_eq!(value["mcpServers"]["exec"]["command"], "exec-mcp");

    fs::write(
        &path,
        br#"{"mcpServers":{"exec-browser":{"command":"someone-else"}}}"#,
    )
    .unwrap();
    write_cursor_config(&root).unwrap();
    let value: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        value["mcpServers"]["exec-browser"]["command"],
        "someone-else"
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_process_spawned_elsewhere_never_makes_the_configuration_unavailable() {
    // A child shares the lock's file description from fork to exec, so without a short wait
    // some of these calls found the lock busy (245 of 3000 in the original reproduction).
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let spawner = {
        let stop = stop.clone();
        std::thread::spawn(move || {
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = std::process::Command::new("/usr/bin/true").status();
            }
        })
    };
    let root = scratch("spawn-race");
    fs::create_dir(root.join(".cursor")).unwrap();
    let failures = (0..1000)
        .filter(|_| write_cursor_config(&root).is_err())
        .count();
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    spawner.join().unwrap();
    fs::remove_dir_all(root).unwrap();
    assert_eq!(failures, 0);
}

#[test]
fn a_lock_held_by_another_writer_is_reported_within_a_bound() {
    let root = scratch("held");
    fs::create_dir(root.join(".cursor")).unwrap();
    let holder = Directory::open_cursor(&root).unwrap();
    holder.try_lock().unwrap();
    let started = std::time::Instant::now();
    assert!(write_cursor_config(&root).is_err());
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
    drop(holder);
    write_cursor_config(&root).unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn approved_cursor_external_profile_is_preserved_byte_for_byte() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join(".cursor")).unwrap();
    let approved = br#"{"mcpServers":{"exec":{"command":"/Applications/Exec.app/Contents/MacOS/exec-mcp","args":["--connection","approved-id","--toolsets","browser"]}}}"#;
    let path = root.path().join(".cursor/mcp.json");
    fs::write(&path, approved).unwrap();
    assert!(write_cursor_config(root.path()).is_err());
    assert_eq!(fs::read(path).unwrap(), approved);
}

#[test]
fn native_cursor_keeps_an_existing_approved_exec_connection() {
    let root = scratch("native-approved");
    fs::create_dir(root.join(".cursor")).unwrap();
    let path = root.join(".cursor/mcp.json");
    let existing = json!({"mcpServers":{"exec":{"command":"approved-relay","args":["--connection","public-id"]}}});
    fs::write(&path, existing.to_string()).unwrap();
    super::browser_mcp_config::write_native_cursor_config(&root).unwrap();
    let result: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(result["mcpServers"]["exec"], existing["mcpServers"]["exec"]);
    assert_eq!(
        result["mcpServers"]["exec-native"],
        json!({"command":"exec-mcp"})
    );
    fs::remove_dir_all(root).unwrap();
}
