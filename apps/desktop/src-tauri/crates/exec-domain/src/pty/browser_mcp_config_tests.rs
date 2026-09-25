use std::fs;
use std::path::PathBuf;

use serde_json::json;

use super::browser_mcp_config::write_cursor_config;

fn scratch(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("exec-browser-mcp-{name}-{}", std::process::id()));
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
    assert_eq!(
        value["mcpServers"]["exec-browser"]["command"],
        "exec-browser-mcp"
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn conflicting_server_is_not_overwritten() {
    let root = scratch("conflict");
    fs::create_dir(root.join(".cursor")).unwrap();
    let path = root.join(".cursor/mcp.json");
    let original = br#"{"mcpServers":{"exec-browser":{"command":"other"}}}"#;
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
