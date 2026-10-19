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
