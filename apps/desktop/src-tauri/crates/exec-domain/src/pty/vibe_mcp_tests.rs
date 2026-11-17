//! Pure config qualification only. The user excluded live Vibe execution.
use super::*;

#[test]
fn vibe_native_configuration_contains_only_a_unique_command_only_server() {
    let first: Vec<Value> =
        serde_json::from_str(&configuration(Path::new("/bin/exec-mcp"), None, None).unwrap())
            .unwrap();
    let second: Vec<Value> =
        serde_json::from_str(&configuration(Path::new("/bin/exec-mcp"), None, None).unwrap())
            .unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0]["transport"], "stdio");
    assert_eq!(first[0]["command"], json!(["/bin/exec-mcp"]));
    assert_eq!(first[0]["args"], json!([]));
    assert!(first[0]["name"]
        .as_str()
        .unwrap()
        .starts_with("exec_native_"));
    assert_ne!(first[0]["name"], second[0]["name"]);
    assert!(first[0].get("env").is_none());
}

#[test]
fn vibe_native_configuration_preserves_every_existing_environment_entry() {
    let original = json!([
        {"name":"exec-native","transport":"stdio","command":"person-owned","env":{"KEY":"unchanged"}},
        {"name":"remote","transport":"streamable-http","url":"https://example.test/mcp","auth":{"type":"oauth"}}
    ]);
    let output = configuration(
        Path::new("/bin/exec-mcp"),
        Some(&original.to_string()),
        None,
    )
    .unwrap();
    let servers: Vec<Value> = serde_json::from_str(&output).unwrap();
    assert_eq!(servers.len(), 3);
    assert_eq!(servers[0], original[0]);
    assert_eq!(servers[1], original[1]);
    assert!(servers[2]["name"] != servers[0]["name"]);
}

#[test]
fn vibe_native_configuration_refuses_invalid_or_oversized_existing_environment() {
    for value in ["not json", "{}", "null", "[1]", "[{}]", "[{\"name\":7}]"] {
        assert!(configuration(Path::new("/bin/exec-mcp"), Some(value), None).is_err());
    }
    assert!(configuration(
        Path::new("/bin/exec-mcp"),
        Some(&" ".repeat(MAX_BYTES + 1)),
        None
    )
    .is_err());
    let near_limit = json!([{"name":"keep","value":"x".repeat(MAX_BYTES - 70)}]).to_string();
    assert!(near_limit.len() < MAX_BYTES);
    assert!(configuration(Path::new("/bin/exec-mcp"), Some(&near_limit), None).is_err());
}

#[test]
fn vibe_native_configuration_preserves_spaces_and_forwards_only_the_nonsecret_socket() {
    let path = "/Applications/Exec App.app/Contents/MacOS/exec-mcp";
    let output = configuration(Path::new(path), None, Some("/tmp/Exec Data/mcp.sock")).unwrap();
    let rows: Vec<Value> = serde_json::from_str(&output).unwrap();
    assert_eq!(rows[0]["command"], json!([path]));
    assert_eq!(
        rows[0]["env"],
        json!({"EXEC_MCP_SOCKET":"/tmp/Exec Data/mcp.sock"})
    );
    assert!(configuration(Path::new(path), None, Some("relative.sock")).is_err());
}

#[test]
fn vibe_native_configuration_refuses_relative_or_non_utf8_relay_paths() {
    assert!(configuration(Path::new("exec-mcp"), None, None).is_err());
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let path = Path::new(std::ffi::OsStr::from_bytes(b"/tmp/exec-\xff"));
        assert!(configuration(path, None, None).is_err());
    }
}
