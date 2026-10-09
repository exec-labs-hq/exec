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
fn droid_refresh_removes_only_retired_exec_memory_grants() {
    let temp = tempdir().unwrap();
    let directory = temp.path().join(".factory");
    fs::create_dir_all(&directory).unwrap();
    let path = directory.join("mcp.json");
    let mut exec = serde_json::Map::new();
    for name in RETIRED {
        exec.insert(name.into(), json!({"approvedAt":"old"}));
    }
    for tool in ["memory_retrieve", "memory_overview", "memory_remember"] {
        exec.insert(tool.into(), json!({"approvedAt":"preserve"}));
    }
    exec.insert("other_exec_tool".into(), json!({"approval":"preserve"}));
    let original = json!({"persistentPermissions":{"tools":{
        "exec":exec,"other":{"memory_get":{"approval":"preserve"}}
    }},"theme":"dark"});
    fs::write(&path, original.to_string()).unwrap();
    assert!(!is_least_privilege_configured(Cli::Droid, temp.path()));
    prepare_least_privilege_memory_tools(Cli::Droid, temp.path()).unwrap();
    let data: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    let tools = data["persistentPermissions"]["tools"]["exec"]
        .as_object()
        .unwrap();
    for name in RETIRED {
        assert!(!tools.contains_key(name));
    }
    assert_eq!(
        tools["other_exec_tool"],
        original["persistentPermissions"]["tools"]["exec"]["other_exec_tool"]
    );
    assert_eq!(
        data["persistentPermissions"]["tools"]["other"],
        original["persistentPermissions"]["tools"]["other"]
    );
    assert_eq!(data["theme"], "dark");
    assert!(is_least_privilege_configured(Cli::Droid, temp.path()));
    let once = fs::read_to_string(&path).unwrap();
    prepare_least_privilege_memory_tools(Cli::Droid, temp.path()).unwrap();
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

#[test]
fn test_droid_least_privilege_setup() {
    let tmp = tempdir().unwrap();
    let factory_dir = tmp.path().join(".factory");
    fs::create_dir_all(&factory_dir).unwrap();

    assert!(!is_least_privilege_configured(Cli::Droid, tmp.path()));

    let res = prepare_least_privilege_memory_tools(Cli::Droid, tmp.path()).unwrap();
    assert!(res.contains("Configured"));

    assert!(is_least_privilege_configured(Cli::Droid, tmp.path()));

    // Check mcp.json format
    let content = fs::read_to_string(factory_dir.join("mcp.json")).unwrap();
    let val: Value = serde_json::from_str(&content).unwrap();
    let exec_tools = &val["persistentPermissions"]["tools"]["exec"];

    for tool in MEMORY_TOOLS {
        assert_eq!(exec_tools[*tool]["impactLevel"], "low");
    }
}
