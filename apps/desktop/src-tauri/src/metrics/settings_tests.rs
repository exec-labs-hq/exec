use super::*;

fn paths() -> (tempfile::TempDir, Paths) {
    let dir = tempfile::tempdir().unwrap();
    let paths = Paths::new(dir.path().join("metrics"));
    (dir, paths)
}

#[test]
fn collection_is_on_by_default_and_follows_the_marker() {
    let (_dir, paths) = paths();
    assert!(enabled(&paths, false));
    set_consent(&paths, false, false).unwrap();
    assert!(!enabled(&paths, false));
    set_consent(&paths, true, false).unwrap();
    assert!(enabled(&paths, false));
    set_consent(&paths, true, false).unwrap();
}

#[test]
fn the_environment_overrides_a_yes_and_leaves_the_marker_untouched() {
    let (_dir, paths) = paths();
    assert!(!enabled(&paths, true));
    set_consent(&paths, false, true).unwrap();
    assert!(
        !paths.disabled_marker().exists(),
        "environment lock must not write the disabled marker"
    );
    set_consent(&paths, false, false).unwrap();
    assert!(paths.disabled_marker().exists());
    set_consent(&paths, true, true).unwrap();
    assert!(
        paths.disabled_marker().exists(),
        "environment lock must not remove an existing disabled marker"
    );

    let vars = |pairs: &'static [(&'static str, &'static str)]| {
        move |name: &str| {
            pairs
                .iter()
                .find(|(k, _)| *k == name)
                .map(|(_, v)| (*v).to_owned())
        }
    };
    assert!(blocked_by_environment(vars(&[("DO_NOT_TRACK", "1")])));
    assert!(blocked_by_environment(vars(&[("EXEC_METRICS", "0")])));
    crate::oss::with_test_oss_mode(Some(true), || {
        assert!(blocked_by_environment(vars(&[])), "OSS mode never uploads");
    });
    crate::oss::with_test_oss_mode(Some(false), || {
        assert!(
            !blocked_by_environment(vars(&[("EXEC_OSS_MODE", "1")])),
            "a launch variable cannot turn a commercial build's metrics off"
        );
    });
    assert!(!blocked_by_environment(vars(&[("DO_NOT_TRACK", "0")])));
    assert!(!blocked_by_environment(vars(&[])));
}

#[test]
fn the_install_id_is_stable_valid_and_replaced_when_corrupt() {
    let (_dir, paths) = paths();
    let first = install_id(&paths).unwrap();
    assert!(is_install_id(&first));
    assert_eq!(install_id(&paths).unwrap(), first);
    fs::write(paths.install_id_file(), "not-a-uuid").unwrap();
    let second = install_id(&paths).unwrap();
    assert!(is_install_id(&second) && second != first);
    fs::write(paths.install_id_file(), first.to_ascii_uppercase()).unwrap();
    assert!(
        is_install_id(&install_id(&paths).unwrap()),
        "an upper-case id would be refused by the API"
    );
}

#[test]
fn opting_out_discards_spool_dir_chunked_pending_install_id_and_running_marker() {
    let (_dir, paths) = paths();
    let _ = install_id(&paths).unwrap();
    let _ = super::super::run::begin(&paths);
    let batch = exec_runtime_metrics::Batch::new(vec![]);
    exec_runtime_metrics::save_pending(&paths.pending(), &batch).unwrap();
    fs::write(paths.pending().with_file_name("pending-1.json"), b"{}").unwrap();
    exec_runtime_metrics::write_spool(&paths.spool(), "child-1-1", &batch).unwrap();
    let temporary_names = ["pending-1234-7.tmp", "pending-2-1234-8.tmp"];
    for name in temporary_names {
        fs::write(paths.base().join(name), b"unsent metrics").unwrap();
    }
    let unrelated = [
        "pending-draft-1234-9.tmp",
        "install_id-1234-9.tmp",
        "disabled-1234-9.tmp",
        "other-1234-9.tmp",
        "pending-1-2-3-4.tmp",
    ];
    for name in unrelated {
        fs::write(paths.base().join(name), b"keep").unwrap();
    }
    discard_stored(&paths);
    for name in temporary_names {
        assert!(
            !paths.base().join(name).exists(),
            "opt-out must clear {name}"
        );
    }
    for name in unrelated {
        assert!(paths.base().join(name).exists());
    }
    assert!(!paths.pending().exists());
    assert!(!paths.pending().with_file_name("pending-1.json").exists());
    assert!(!paths.spool().exists());
    assert!(!paths.install_id_file().exists());
    assert!(!paths.running_marker().exists());
}

#[cfg(unix)]
#[test]
fn install_id_and_markers_use_owner_only_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let (_dir, paths) = paths();
    let _ = install_id(&paths).unwrap();
    set_consent(&paths, false, false).unwrap();
    let _ = super::super::run::begin(&paths);
    let dir_mode = fs::symlink_metadata(&paths.base)
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    let id_mode = fs::symlink_metadata(paths.install_id_file())
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    let dis_mode = fs::symlink_metadata(paths.disabled_marker())
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    let run_mode = fs::symlink_metadata(paths.running_marker())
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(dir_mode, 0o700);
    assert_eq!(id_mode, 0o600);
    assert_eq!(dis_mode, 0o600);
    assert_eq!(run_mode, 0o600);
}
