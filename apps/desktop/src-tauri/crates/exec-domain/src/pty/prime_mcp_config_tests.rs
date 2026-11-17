use super::*;

#[test]
fn null_server_map_registers_atomically_without_the_vendor_cli() {
    let root = root();
    let file = root.path().join("settings.json");
    save(
        root.path(),
        &json!({"mcpServers":null,"model":"keep","custom":{"nested":[1,true,"keep"]}}),
    );
    fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
    let program = vendor(root.path(), "correct");
    let owner =
        prepare_with_environment(&program, Path::new("/bin/true"), &environment(root.path()))
            .unwrap();
    let value: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(value["mcpServers"]["exec-native"], expected());
    assert_eq!(value["model"], "keep");
    assert_eq!(value["custom"], json!({"nested":[1,true,"keep"]}));
    assert_eq!(
        fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert!(!root.path().join("invoked.json").exists());
    drop(owner);
}

#[test]
fn direct_registration_refuses_invalid_shapes_and_oversized_output_without_changes() {
    for value in [
        json!([]),
        json!({"mcpServers":[]}),
        json!({"mcpServers":false}),
        json!({"mcpServers":{"exec-native":{"command":"foreign"}}}),
        json!({"mcpServers":null,"large":"x".repeat(MAX_BYTES as usize-100)}),
    ] {
        let root = root();
        let before = save(root.path(), &value);
        assert!(config::ensure(root.path(), &expected()).is_err());
        assert_eq!(fs::read(root.path().join("settings.json")).unwrap(), before);
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }
}

#[test]
fn direct_registration_rechecks_original_bytes_and_permissions_before_commit() {
    use crate::pty::browser_mcp_fs::Directory;
    for permissions_change in [false, true] {
        let root = root();
        let file = root.path().join("settings.json");
        fs::write(&file, b"{}").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();
        let directory = Directory::open_worktree(root.path()).unwrap();
        let (before, mode) = directory
            .read_regular("settings.json", MAX_BYTES)
            .unwrap()
            .unwrap();
        if permissions_change {
            fs::set_permissions(&file, fs::Permissions::from_mode(0o400)).unwrap();
        } else {
            fs::write(&file, b"concurrent edit").unwrap();
        }
        assert!(config::write_atomic(&directory, b"changed", Some(&before), Some(&mode)).is_err());
        assert_eq!(
            fs::read(&file).unwrap(),
            if permissions_change {
                b"{}".as_slice()
            } else {
                b"concurrent edit".as_slice()
            }
        );
        if permissions_change {
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o400
            );
        }
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    }
}

#[test]
fn direct_registration_refuses_symlinks_and_bounds_its_directory_lock() {
    use crate::pty::browser_mcp_fs::Directory;
    let root = root();
    let outside = root.path().join("outside");
    fs::write(&outside, b"{}").unwrap();
    symlink(&outside, root.path().join("settings.json")).unwrap();
    assert!(config::ensure(root.path(), &expected()).is_err());
    assert_eq!(fs::read(&outside).unwrap(), b"{}");
    let lock = Directory::open_worktree(root.path()).unwrap();
    lock.try_lock().unwrap();
    let start = Instant::now();
    assert!(config::ensure(root.path(), &expected()).is_err());
    assert!(start.elapsed() < Duration::from_secs(2));
}

#[test]
fn parallel_native_config_writers_converge_preserving_foreign_servers() {
    let root = root();
    save(
        root.path(),
        &json!({"mcpServers":{"other":{"command":"keep"}},"custom":7}),
    );
    let handles: Vec<_> = (0..4)
        .map(|_| {
            let path = root.path().to_path_buf();
            std::thread::spawn(move || config::ensure(&path, &expected()))
        })
        .collect();
    for handle in handles {
        handle.join().unwrap().unwrap();
    }
    let data: Value =
        serde_json::from_slice(&fs::read(root.path().join("settings.json")).unwrap()).unwrap();
    assert_eq!(data["mcpServers"]["other"]["command"], "keep");
    assert_eq!(data["mcpServers"]["exec-native"], expected());
    assert_eq!(data["custom"], 7);
}

#[test]
fn fresh_nested_agent_root_is_created_with_private_directories_and_configuration() {
    let root = root();
    let base = root.path().canonicalize().unwrap();
    let agent = base.join("new-prime/nested/agent");
    config::ensure(&agent, &expected()).unwrap();
    assert!(config::registration(&agent, &expected()).unwrap());
    for path in [
        base.join("new-prime"),
        base.join("new-prime/nested"),
        agent.clone(),
    ] {
        assert_eq!(
            fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }
    assert_eq!(
        fs::metadata(agent.join("settings.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
}

#[test]
fn missing_root_creation_refuses_symlink_file_dotdot_and_too_many_components() {
    let root = root();
    let base = root.path().canonicalize().unwrap();
    fs::create_dir(base.join("real")).unwrap();
    fs::create_dir(base.join("real/existing")).unwrap();
    symlink(base.join("real"), base.join("alias")).unwrap();
    fs::write(base.join("file"), b"keep").unwrap();
    for path in [
        base.join("alias/missing"),
        base.join("alias/existing/missing"),
        base.join("file/missing"),
        base.join("missing/../escaped/agent"),
    ] {
        assert!(config::ensure(&path, &expected()).is_err());
    }
    let mut over = base.clone();
    for _ in 0..65 {
        over.push("new");
    }
    assert!(config::ensure(&over, &expected()).is_err());
    assert!(!base.join("new").exists());
    assert!(!base.join("missing").exists());
    assert!(!base.join("escaped").exists());
    assert!(!base.join("real/missing").exists());
    assert!(!base.join("real/existing/missing").exists());
    assert_eq!(fs::read(base.join("file")).unwrap(), b"keep");
}

#[test]
fn root_creation_allows_exactly_sixty_four_missing_components() {
    let root = root();
    let base = root.path().canonicalize().unwrap();
    let mut path = base;
    for _ in 0..64 {
        path.push("new");
    }
    config::ensure(&path, &expected()).unwrap();
    assert!(config::registration(&path, &expected()).unwrap());
}

#[test]
fn already_existing_root_keeps_its_previous_path_resolution() {
    let root = root();
    let base = root.path().canonicalize().unwrap();
    fs::create_dir(base.join("parent")).unwrap();
    fs::create_dir(base.join("agent")).unwrap();
    config::ensure(&base.join("parent/../agent"), &expected()).unwrap();
    assert!(config::registration(&base.join("agent"), &expected()).unwrap());
}
