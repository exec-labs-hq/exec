use super::{ensure, Cli};
use std::os::unix::fs::PermissionsExt;

#[test]
fn approved_external_registration_is_never_removed_or_overwritten() {
    let temp = tempfile::tempdir().unwrap();
    let log = temp.path().join("calls.jsonl");
    let program = temp.path().join("fake-agent");
    let script=format!("#!/usr/bin/python3\nimport json, sys\nwith open({}, 'a') as log:\n log.write(json.dumps(sys.argv[1:]) + '\\n')\nprint(json.dumps({{'mcpServers': {{'exec': {{'command': '/x/exec-mcp', 'args': ['--connection', 'approved-id']}}}}}}))\n",serde_json::to_string(log.to_str().unwrap()).unwrap());
    std::fs::write(&program, script).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    ensure(Cli::Copilot, &program, std::path::Path::new("/x/exec-mcp"));
    let calls = std::fs::read_to_string(log).unwrap();
    assert!(
        !calls.contains("remove") && !calls.contains("add"),
        "existing approved configuration must be preserved: {calls}"
    );
}

#[test]
fn a_project_entry_with_a_legacy_name_requires_review_before_removal() {
    let temp = tempfile::tempdir().unwrap();
    let log = temp.path().join("calls.jsonl");
    let program = temp.path().join("fake-agent");
    let script=format!("#!/usr/bin/python3\nimport sys\nwith open({}, 'a') as log:\n log.write(' '.join(sys.argv[1:]))\n",serde_json::to_string(log.to_str().unwrap()).unwrap());
    std::fs::write(&program, script).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    super::preserve_legacy_from_worktree(Cli::Qwen, &program, temp.path());
    assert!(
        !log.exists(),
        "a server name does not prove Exec owns a project configuration entry"
    );
}
