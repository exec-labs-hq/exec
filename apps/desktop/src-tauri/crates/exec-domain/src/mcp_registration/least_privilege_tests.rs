use super::*;
use tempfile::tempdir;

const RETIRED: [&str; 4] = [
    "memory_search",
    "memory_get",
    "memory_feedback",
    "trajectory_outcome",
];

#[test]
fn memory_permissions_include_only_the_three_supported_tools() {
    assert_eq!(
        MEMORY_TOOLS,
        ["memory_retrieve", "memory_overview", "memory_remember"]
    );
}

#[test]
fn antigravity_refresh_removes_only_retired_exec_memory_grants() {
    let temp = tempdir().unwrap();
    let directory = temp.path().join(".gemini/antigravity-cli");
    fs::create_dir_all(&directory).unwrap();
    let path = directory.join("settings.json");
    let mut grants = RETIRED
        .iter()
        .map(|name| json!(format!("mcp(exec/{name})")))
        .collect::<Vec<_>>();
    for tool in ["memory_retrieve", "memory_overview", "memory_remember"] {
        grants.push(json!(format!("mcp(exec/{tool})")));
    }
    grants.extend([json!("mcp(other/memory_get)"), json!("read(project)")]);
    fs::write(
        &path,
        json!({"permissions":{"allow":grants},"theme":"dark"}).to_string(),
    )
    .unwrap();
    assert!(!is_least_privilege_configured(
        Cli::Antigravity,
        temp.path()
    ));
    prepare_least_privilege_memory_tools(Cli::Antigravity, temp.path()).unwrap();
    let data: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    let grants = data["permissions"]["allow"].as_array().unwrap();
    for name in RETIRED {
        assert!(!grants.contains(&json!(format!("mcp(exec/{name})"))));
    }
    assert!(grants.contains(&json!("mcp(other/memory_get)")));
    assert!(grants.contains(&json!("read(project)")));
    assert_eq!(data["theme"], "dark");
    assert!(is_least_privilege_configured(Cli::Antigravity, temp.path()));
    let once = fs::read_to_string(&path).unwrap();
    prepare_least_privilege_memory_tools(Cli::Antigravity, temp.path()).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), once);
}

#[test]
fn test_antigravity_least_privilege_setup() {
    let tmp = tempdir().unwrap();
    let agy_dir = tmp.path().join(".gemini").join("antigravity-cli");
    fs::create_dir_all(&agy_dir).unwrap();

    assert!(!is_least_privilege_configured(Cli::Antigravity, tmp.path()));

    let res = prepare_least_privilege_memory_tools(Cli::Antigravity, tmp.path()).unwrap();
    assert!(res.contains("Configured"));

    assert!(is_least_privilege_configured(Cli::Antigravity, tmp.path()));

    // Check settings.json format
    let content = fs::read_to_string(agy_dir.join("settings.json")).unwrap();
    let val: Value = serde_json::from_str(&content).unwrap();
    let allow = val["permissions"]["allow"].as_array().unwrap();

    for tool in MEMORY_TOOLS {
        let perm = format!("mcp(exec/{tool})");
        assert!(allow.iter().any(|v| v.as_str() == Some(&perm)));
    }
    assert!(!allow.iter().any(|v| v.as_str() == Some("mcp(*)")));
}

fn settings_with(home: &Path, body: Value) -> std::path::PathBuf {
    let directory = home.join(".gemini/antigravity-cli");
    fs::create_dir_all(&directory).unwrap();
    let path = directory.join("settings.json");
    fs::write(&path, body.to_string()).unwrap();
    path
}

#[test]
fn the_four_worker_tools_are_granted_beside_what_the_person_already_allowed() {
    let temp = tempdir().unwrap();
    let path = settings_with(
        temp.path(),
        json!({"permissions":{"allow":["command(*)","mcp(exec/computer_frame)"]},"model":"M"}),
    );
    assert_eq!(allow_worker_tools(Cli::Antigravity, temp.path()), Ok(4));
    let data: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    let grants = data["permissions"]["allow"].as_array().unwrap();
    for tool in [
        "orchestration_status",
        "orchestration_send",
        "orchestration_wait",
        "orchestration_report",
    ] {
        assert!(
            grants.contains(&json!(format!("mcp(exec/{tool})"))),
            "{tool}"
        );
    }
    assert!(grants.contains(&json!("command(*)")));
    assert!(grants.contains(&json!("mcp(exec/computer_frame)")));
    assert_eq!(data["model"], "M");
}

#[test]
fn nothing_that_starts_stops_or_promotes_agents_is_granted() {
    for tool in WORKER_TOOLS {
        assert!(
            !["delegate", "stop", "lease", "catalog"]
                .iter()
                .any(|n| tool.ends_with(n)),
            "{tool}"
        );
    }
}

#[test]
fn granting_twice_changes_nothing_the_second_time_and_leaves_no_temporary_file() {
    let temp = tempdir().unwrap();
    let path = settings_with(temp.path(), json!({"permissions":{"allow":[]}}));
    assert_eq!(allow_worker_tools(Cli::Antigravity, temp.path()), Ok(4));
    let first = fs::read_to_string(&path).unwrap();
    assert_eq!(allow_worker_tools(Cli::Antigravity, temp.path()), Ok(0));
    assert_eq!(fs::read_to_string(&path).unwrap(), first);
    let leftovers: Vec<_> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().contains("exec-tmp"))
        .collect();
    assert!(leftovers.is_empty());
}

#[test]
fn a_person_who_never_ran_antigravity_has_nothing_changed() {
    let temp = tempdir().unwrap();
    assert!(allow_worker_tools(Cli::Antigravity, temp.path()).is_err());
    assert!(!temp.path().join(".gemini").exists());
}

#[test]
fn a_settings_file_without_permissions_gets_a_list_and_keeps_its_other_keys() {
    let temp = tempdir().unwrap();
    let path = settings_with(temp.path(), json!({"theme":"dark"}));
    assert_eq!(allow_worker_tools(Cli::Antigravity, temp.path()), Ok(4));
    let data: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(data["theme"], "dark");
    assert_eq!(data["permissions"]["allow"].as_array().unwrap().len(), 4);
}

#[test]
fn malformed_jsonc_and_non_object_shapes_fail_closed_leaving_bytes_identical() {
    for raw in [
        "// user JSONC comment\n{\"permissions\": {\"allow\": []}}\n",
        "{\"permissions\": {\"allow\": [\"read(project)\", ]}}",
        "[\"not\", \"an\", \"object\"]",
        "\"scalar\"",
        "{\"permissions\": \"strict\"}",
        "{\"permissions\": {\"allow\": \"all\"}}",
        "{\"permissions\": {\"allow\": {\"mcp\": true}}}",
    ] {
        let temp = tempdir().unwrap();
        let dir = temp.path().join(".gemini/antigravity-cli");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        fs::write(&path, raw.as_bytes()).unwrap();

        assert!(allow_worker_tools(Cli::Antigravity, temp.path()).is_err());
        assert!(prepare_least_privilege_memory_tools(Cli::Antigravity, temp.path()).is_err());
        assert_eq!(fs::read(&path).unwrap(), raw.as_bytes(), "altered {raw:?}");
    }
}

#[cfg(unix)]
#[test]
fn symlinks_are_refused_and_0600_or_existing_permissions_are_preserved() {
    use std::os::unix::fs::{symlink, PermissionsExt};

    let temp = tempdir().unwrap();
    let dir = temp.path().join(".gemini/antigravity-cli");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("settings.json");

    // Newly created settings.json defaults to 0600.
    assert_eq!(allow_worker_tools(Cli::Antigravity, temp.path()), Ok(4));
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );

    // Existing 0600 mode is preserved across updates.
    prepare_least_privilege_memory_tools(Cli::Antigravity, temp.path()).unwrap();
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );

    // Existing custom mode (0640) is preserved without widening to 0644.
    fs::write(&path, r#"{"theme":"light"}"#).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
    assert_eq!(allow_worker_tools(Cli::Antigravity, temp.path()), Ok(4));
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o640
    );

    // Symlinked settings.json is refused and leaves target untouched.
    let outside = temp.path().join("outside.json");
    fs::write(&outside, r#"{"secret":true}"#).unwrap();
    fs::remove_file(&path).unwrap();
    symlink(&outside, &path).unwrap();
    assert!(allow_worker_tools(Cli::Antigravity, temp.path()).is_err());
    assert!(!is_least_privilege_configured(
        Cli::Antigravity,
        temp.path()
    ));
    assert_eq!(fs::read_to_string(&outside).unwrap(), r#"{"secret":true}"#);
}

#[cfg(unix)]
#[test]
fn concurrent_writes_never_collide_widen_mode_or_drop_grants() {
    use std::os::unix::fs::PermissionsExt;
    use std::sync::{Arc, Barrier};

    let temp = Arc::new(tempdir().unwrap());
    let path = settings_with(temp.path(), json!({"theme":"dark"}));
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();

    let barrier = Arc::new(Barrier::new(8));
    let mut handles = Vec::new();
    for idx in 0..8 {
        let home = temp.clone();
        let gate = barrier.clone();
        handles.push(std::thread::spawn(move || {
            gate.wait();
            if idx % 2 == 0 {
                allow_worker_tools(Cli::Antigravity, home.path()).unwrap();
            } else {
                prepare_least_privilege_memory_tools(Cli::Antigravity, home.path()).unwrap();
            }
        }));
    }
    for handle in handles {
        handle.join().unwrap();
    }

    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let parsed: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    let allow = parsed["permissions"]["allow"].as_array().unwrap();
    for tool in WORKER_TOOLS.iter().chain(MEMORY_TOOLS.iter()) {
        assert!(
            allow.contains(&json!(format!("mcp(exec/{tool})"))),
            "{tool}"
        );
    }
    let leftovers: Vec<_> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().contains("exec-tmp"))
        .collect();
    assert!(leftovers.is_empty());
}
