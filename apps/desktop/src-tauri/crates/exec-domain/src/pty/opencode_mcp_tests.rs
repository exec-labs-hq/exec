use super::*;
use serde_json::json;
use std::os::unix::fs::{symlink, PermissionsExt};
#[test]
fn native_opencode_uses_additive_layer_without_reading_or_rewriting_user_macros() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join(".opencode");
    std::fs::create_dir(&directory).unwrap();
    let foreign = directory.join("opencode.json");
    let raw = "// valid vendor syntax\n{\"server\":{\"port\":{env:PORT}},\"mcp\":{},}";
    std::fs::write(&foreign, raw).unwrap();
    std::fs::set_permissions(&foreign, std::fs::Permissions::from_mode(0o640)).unwrap();
    prepare(root.path(), Path::new("/Exec App/exec-mcp"), None).unwrap();
    let own = directory.join("opencode.jsonc");
    let config: serde_json::Value = serde_json::from_slice(&std::fs::read(&own).unwrap()).unwrap();
    let servers = config["mcp"].as_object().unwrap();
    assert!(servers.keys().next().unwrap().starts_with("exec-native-"));
    assert_eq!(
        servers.values().next().unwrap()["command"],
        json!(["/Exec App/exec-mcp"])
    );
    assert!(!config.to_string().contains("TOKEN"));
    assert_eq!(std::fs::read_to_string(&foreign).unwrap(), raw);
    assert_eq!(
        std::fs::metadata(&foreign).unwrap().permissions().mode() & 0o777,
        0o640
    );
    prepare(root.path(), Path::new("/Exec App/exec-mcp"), None).unwrap();
    assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 2);
}
#[test]
fn native_opencode_preserves_both_foreign_slots_and_symlink_targets() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join(".opencode");
    std::fs::create_dir(&directory).unwrap();
    let external = root.path().join("external");
    std::fs::write(&external, "{\"model\":\"saved\"}").unwrap();
    symlink(&external, directory.join("opencode.json")).unwrap();
    std::fs::write(directory.join("opencode.jsonc"), "// foreign\n{}").unwrap();
    assert!(prepare(root.path(), Path::new("/Exec/exec-mcp"), None).is_err());
    assert_eq!(
        std::fs::read_to_string(external).unwrap(),
        "{\"model\":\"saved\"}"
    );
    assert_eq!(
        std::fs::read_to_string(directory.join("opencode.jsonc")).unwrap(),
        "// foreign\n{}"
    );
}

#[test]
fn native_opencode_cannot_claim_tools_ready_when_project_loading_is_disabled() {
    for value in ["1", "true", "TRUE", "TrUe"] {
        let root = tempfile::tempdir().unwrap();
        assert!(
            prepare(root.path(), Path::new("/Exec/exec-mcp"), Some(value)).is_err(),
            "{value}"
        );
        assert!(!root.path().join(".opencode").exists());
    }
    for value in ["0", "false", "yes", " true "] {
        let root = tempfile::tempdir().unwrap();
        prepare(root.path(), Path::new("/Exec/exec-mcp"), Some(value)).unwrap();
    }
}
