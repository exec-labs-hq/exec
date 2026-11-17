use super::*;
use serde_json::{json, Value};
use std::{
    fs,
    os::unix::fs::{symlink, PermissionsExt},
};

const STUB: &str = "/Applications/Exec.app/Contents/MacOS/exec-mcp";

#[test]
fn legacy_native_mcp_creates_each_supported_project_configuration() {
    for (harness, directory, file) in [
        ("antigravity_cli", ".agents", "mcp_config.json"),
        ("kimi_code", ".kimi-code", "mcp.json"),
        ("grok_build", ".grok", "config.toml"),
    ] {
        let root = tempfile::tempdir().unwrap();
        prepare(root.path(), harness, Path::new(STUB)).unwrap();
        let raw = fs::read_to_string(root.path().join(directory).join(file))
            .expect("native startup must create its project MCP descriptor");
        if harness == "grok_build" {
            let config: toml_edit::Document = raw.parse().unwrap();
            assert_eq!(
                config["mcp_servers"]["exec-native"]["command"].as_str(),
                Some(STUB)
            );
        } else {
            let config: Value = serde_json::from_str(&raw).unwrap();
            assert_eq!(
                config["mcpServers"]["exec-native"],
                json!({"command":STUB,"args":[]})
            );
        }
        assert!(!raw.contains("EXEC_MCP_TOKEN"));
    }
}

#[test]
fn legacy_native_mcp_json_preserves_settings_approved_exec_and_other_servers() {
    for (harness, folder, file) in [
        ("antigravity", ".agents", "mcp_config.json"),
        ("kimi_code", ".kimi-code", "mcp.json"),
    ] {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join(folder)).unwrap();
        let path = root.path().join(folder).join(file);
        let original = json!({"future":{"setting":[true,3]},"mcpServers":{"exec":{"command":"approved","args":["--connection","keep"]},"other":{"url":"https://example.invalid/mcp"}}});
        fs::write(&path, original.to_string()).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        prepare(root.path(), harness, Path::new(STUB)).unwrap();
        let mut after: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            after["mcpServers"].as_object_mut().unwrap().remove(SERVER),
            Some(json!({"command":STUB,"args":[]}))
        );
        assert_eq!(after, original);
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o640
        );
    }
}

#[test]
fn legacy_native_mcp_grok_preserves_comments_inline_tables_and_resume_settings() {
    for original in [
        "# retain header\nmodel = 'keep' # retain setting\n[cli]\nuse_leader = true\n[mcp_servers.exec]\ncommand = 'approved' # retain connection\nargs = ['--connection', 'keep']\n",
        "# inline server definitions\nmodel = 'keep'\nmcp_servers = { exec = { command = 'approved', args = [] } }\n",
    ] {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join(".grok")).unwrap();
        let path = root.path().join(".grok/config.toml");
        fs::write(&path, original).unwrap();
        prepare(root.path(), "grok_build", Path::new(STUB)).unwrap();
        let raw = fs::read_to_string(path).unwrap();
        let config: toml_edit::Document = raw.parse().unwrap();
        assert_eq!(config["model"].as_str(), Some("keep"));
        assert_eq!(config["mcp_servers"]["exec"]["command"].as_str(), Some("approved"));
        assert_eq!(config["mcp_servers"][SERVER]["command"].as_str(), Some(STUB));
        for comment in original.lines().filter_map(|line| line.find('#').map(|at| &line[at..])) {
            assert!(raw.contains(comment));
        }
    }
}

#[test]
fn legacy_native_mcp_exact_entry_is_a_byte_preserving_noop() {
    for (harness, folder, file, original) in [
        (
            "kimi_code",
            ".kimi-code",
            "mcp.json",
            format!(
                "{{ \"mcpServers\": {{\"exec-native\":{{\"args\": [], \"command\": {}}}}}}}\n",
                json!(STUB)
            ),
        ),
        (
            "grok_build",
            ".grok",
            "config.toml",
            format!(
                "# exact entry\n[mcp_servers.exec-native]\nargs = [] # retain this\ncommand = {}\n",
                json!(STUB)
            ),
        ),
    ] {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join(folder)).unwrap();
        let path = root.path().join(folder).join(file);
        fs::write(&path, &original).unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        prepare(root.path(), harness, Path::new(STUB)).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        assert_eq!(fs::metadata(path).unwrap().modified().unwrap(), modified);
    }
}

#[test]
fn legacy_native_mcp_foreign_collisions_and_invalid_configs_are_unchanged() {
    for (harness, folder, file, originals) in [
        (
            "kimi_code",
            ".kimi-code",
            "mcp.json",
            vec![
                "null",
                "[]",
                "{broken",
                "{\"mcpServers\":null}",
                "{\"mcpServers\":{\"exec-native\":{\"command\":\"other\"}}}",
            ],
        ),
        (
            "grok_build",
            ".grok",
            "config.toml",
            vec![
                "[broken",
                "mcp_servers = 'wrong'",
                "[mcp_servers.exec-native]\ncommand = 'other'\nargs = []",
                "[mcp_servers]\nexec-native = 'foreign'",
            ],
        ),
    ] {
        for original in originals {
            let root = tempfile::tempdir().unwrap();
            fs::create_dir(root.path().join(folder)).unwrap();
            let path = root.path().join(folder).join(file);
            fs::write(&path, original).unwrap();
            assert!(
                prepare(root.path(), harness, Path::new(STUB)).is_err(),
                "{original}"
            );
            assert_eq!(fs::read_to_string(path).unwrap(), original);
        }
    }
}

#[test]
fn legacy_native_mcp_refuses_symlink_folders_and_nonregular_files() {
    for kind in ["folder", "file", "directory", "fifo"] {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let folder = root.path().join(".agents");
        let path = folder.join("mcp_config.json");
        if kind == "folder" {
            symlink(outside.path(), &folder).unwrap();
        } else {
            fs::create_dir(&folder).unwrap();
            match kind {
                "file" => {
                    fs::write(outside.path().join("config"), b"{}").unwrap();
                    symlink(outside.path().join("config"), &path).unwrap();
                }
                "directory" => fs::create_dir(&path).unwrap(),
                _ => {
                    use std::os::unix::ffi::OsStrExt;
                    let name = std::ffi::CString::new(path.as_os_str().as_bytes()).unwrap();
                    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
                }
            }
        }
        assert!(prepare(root.path(), "antigravity_cli", Path::new(STUB)).is_err());
        assert!(!outside.path().join("mcp_config.json").exists());
        if kind == "file" {
            assert_eq!(fs::read(outside.path().join("config")).unwrap(), b"{}");
        }
    }
}

#[test]
fn legacy_native_mcp_bounds_input_and_output_and_preserves_private_permissions() {
    for original in [
        vec![b' '; MAX_BYTES as usize + 1],
        json!({"padding":"x".repeat(MAX_BYTES as usize - 30)})
            .to_string()
            .into_bytes(),
    ] {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join(".kimi-code")).unwrap();
        let path = root.path().join(".kimi-code/mcp.json");
        fs::write(&path, &original).unwrap();
        assert!(prepare(root.path(), "kimi_code", Path::new(STUB)).is_err());
        assert_eq!(fs::read(path).unwrap(), original);
    }
    let root = tempfile::tempdir().unwrap();
    prepare(root.path(), "antigravity_cli", Path::new(STUB)).unwrap();
    assert_eq!(
        fs::metadata(root.path().join(".agents/mcp_config.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
}

#[test]
fn legacy_native_mcp_atomic_write_preserves_concurrent_content_or_mode_change() {
    for change_mode in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("mcp.json");
        fs::write(&path, b"{}").unwrap();
        let directory = Directory::open_worktree(root.path()).unwrap();
        let snapshot = directory.read_regular("mcp.json", MAX_BYTES).unwrap();
        if change_mode {
            fs::set_permissions(&path, fs::Permissions::from_mode(0o400)).unwrap();
        } else {
            fs::write(&path, b"concurrent edit").unwrap();
        }
        assert!(write_atomic(&directory, "mcp.json", b"replacement", &snapshot).is_err());
        assert_eq!(
            fs::read(&path).unwrap(),
            if change_mode {
                b"{}".as_slice()
            } else {
                b"concurrent edit".as_slice()
            }
        );
        if change_mode {
            assert_eq!(
                fs::metadata(path).unwrap().permissions().mode() & 0o777,
                0o400
            );
        }
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }
}

#[test]
fn legacy_native_mcp_directory_lock_and_untrusted_inputs_are_bounded() {
    let root = tempfile::tempdir().unwrap();
    assert!(prepare(root.path(), "unknown", Path::new(STUB)).is_err());
    assert!(prepare(root.path(), "grok_build", Path::new("relative")).is_err());
    assert!(prepare(Path::new("relative"), "grok_build", Path::new(STUB)).is_err());
    fs::create_dir(root.path().join(".grok")).unwrap();
    let directory = Directory::open_worktree(root.path())
        .unwrap()
        .child(".grok", false)
        .unwrap();
    directory.try_lock().unwrap();
    let start = std::time::Instant::now();
    assert!(prepare(root.path(), "grok_build", Path::new(STUB)).is_err());
    assert!(start.elapsed() < Duration::from_secs(2));
    assert_eq!(fs::read_dir(root.path().join(".grok")).unwrap().count(), 0);
}

#[test]
fn legacy_native_mcp_kimi_accepts_its_supported_empty_configurations() {
    for bytes in [
        b"".as_slice(),
        b" \n\t\r".as_slice(),
        "\u{feff}\u{a0}\u{3000}".as_bytes(),
    ] {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join(".kimi-code")).unwrap();
        fs::write(root.path().join(".kimi-code/mcp.json"), bytes).unwrap();
        prepare(root.path(), "kimi_code", Path::new(STUB)).unwrap();
    }
    assert!(!kimi_empty("\u{85}".as_bytes()));
}
