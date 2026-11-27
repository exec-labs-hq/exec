use super::*;

fn launch_batch(value: f64) -> Batch {
    Batch::new(vec![Sample {
        name: APP_LAUNCHES_TOTAL.into(),
        labels: Default::default(),
        value,
        buckets: vec![],
        sum: 0.0,
    }])
}

#[test]
fn spool_files_round_trip_once_and_are_removed() {
    let dir = tempfile::tempdir().unwrap();
    write_spool(dir.path(), "harness-host-1-1", &launch_batch(3.0)).unwrap();
    write_spool(dir.path(), "harness-host-1-2", &launch_batch(4.0)).unwrap();
    let batches = drain_spool(dir.path());
    let total: f64 = batches
        .iter()
        .flat_map(|b| &b.samples)
        .map(|s| s.value)
        .sum();
    assert_eq!((batches.len(), total), (2, 7.0));
    assert!(
        drain_spool(dir.path()).is_empty(),
        "a delivered file must not be delivered twice"
    );
}

#[test]
fn a_bad_spool_file_is_removed_and_never_blocks_the_good_ones() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("garbage.json"), b"{not json").unwrap();
    std::fs::write(
        dir.path().join("huge.json"),
        vec![b' '; SPOOL_MAX_BYTES as usize + 1],
    )
    .unwrap();
    std::fs::write(dir.path().join("half-written.tmp"), b"{\"v\":1").unwrap();
    write_spool(dir.path(), "good", &launch_batch(1.0)).unwrap();
    let batches = drain_spool(dir.path());
    assert_eq!(batches.len(), 1);
    assert!(!dir.path().join("garbage.json").exists() && !dir.path().join("huge.json").exists());
    assert!(
        dir.path().join("half-written.tmp").exists(),
        "an in-progress write belongs to its writer"
    );
}

#[test]
fn a_missing_spool_directory_is_just_empty() {
    assert!(drain_spool(std::path::Path::new("/nonexistent/exec/spool")).is_empty());
}

#[test]
fn pending_batches_survive_a_restart_once() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pending.json");
    assert!(load_pending(&path).is_none());
    save_pending(&path, &launch_batch(2.0)).unwrap();
    assert_eq!(load_pending(&path).unwrap().samples[0].value, 2.0);
    assert!(load_pending(&path).is_none(), "loading consumes the file");
}

#[test]
fn the_wire_format_matches_what_the_api_reads() {
    let json = serde_json::to_string(&launch_batch(1.0)).unwrap();
    assert_eq!(
        json,
        r#"{"v":1,"samples":[{"n":"exec_app_launches_total","v":1.0}]}"#
    );
}

fn set_age(path: &std::path::Path, age: std::time::Duration) {
    let mtime = std::time::SystemTime::now() - age;
    let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
    file.set_modified(mtime).unwrap();
}

#[test]
fn pending_files_keep_three_day_batches_and_drop_thirty_one_day_batches() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pending.json");

    save_pending(&path, &launch_batch(5.0)).unwrap();
    set_age(&path, std::time::Duration::from_secs(3 * 24 * 60 * 60));
    assert_eq!(
        load_pending(&path)
            .expect("3-day pending batch kept")
            .samples[0]
            .value,
        5.0
    );

    save_pending(&path, &launch_batch(9.0)).unwrap();
    set_age(&path, std::time::Duration::from_secs(31 * 24 * 60 * 60));
    assert!(load_pending(&path).is_none());
    assert!(!path.exists());
}

#[test]
fn save_and_load_pending_preserve_more_than_max_batch_samples_and_64k_across_chunks() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pending.json");
    let samples: Vec<Sample> = (0..700)
        .map(|i| Sample {
            name: AGENT_SESSION_OPERATIONS_TOTAL.into(),
            labels: [
                ("harness".into(), "claude_code".into()),
                ("operation".into(), "create".into()),
                ("outcome".into(), format!("series-outcome-{i:04}")),
            ]
            .into(),
            value: 1.0,
            buckets: vec![],
            sum: 0.0,
        })
        .collect();
    save_pending(&path, &Batch::new(samples)).unwrap();
    assert!(dir.path().join("pending.json").exists());
    assert!(dir.path().join("pending-1.json").exists());
    assert!(dir.path().join("pending-2.json").exists());

    let loaded = load_pending(&path).expect("chunked pending batches loaded");
    assert_eq!(loaded.samples.len(), 700);
    assert!(load_pending(&path).is_none());

    save_pending(&path, &loaded).unwrap();
    remove_pending(&path);
    assert!(!dir.path().join("pending.json").exists());
    assert!(!dir.path().join("pending-1.json").exists());
    assert!(!dir.path().join("pending-2.json").exists());
}

#[test]
fn drain_spool_keeps_multi_day_json_files_and_caps_count_and_bytes_oldest_first() {
    let dir = tempfile::tempdir().unwrap();
    write_spool(dir.path(), "three-days-ago", &launch_batch(4.0)).unwrap();
    set_age(
        &dir.path().join("three-days-ago.json"),
        std::time::Duration::from_secs(3 * 24 * 60 * 60),
    );
    let stale_tmp = dir.path().join("orphan.tmp");
    std::fs::write(&stale_tmp, b"partial").unwrap();
    set_age(&stale_tmp, std::time::Duration::from_secs(2 * 24 * 60 * 60));

    let batches = drain_spool(dir.path());
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].samples[0].value, 4.0);
    assert!(!stale_tmp.exists(), "24h orphaned tmp file is cleaned up");
}

#[test]
fn drain_spool_drops_only_excess_oldest_files_when_over_file_count_cap() {
    let dir = tempfile::tempdir().unwrap();
    let total = SPOOL_MAX_FILES + 4;
    for i in 0..total {
        let name = format!("item-{i:04}");
        write_spool(dir.path(), &name, &launch_batch(i as f64 + 1.0)).unwrap();
        let age = std::time::Duration::from_secs((total - i) as u64 * 10);
        set_age(&dir.path().join(format!("{name}.json")), age);
    }
    let batches = drain_spool(dir.path());
    assert_eq!(batches.len(), SPOOL_MAX_FILES);
    assert_eq!(batches[0].samples[0].value, 5.0);
    assert_eq!(batches[SPOOL_MAX_FILES - 1].samples[0].value, total as f64);
    assert!(drain_spool(dir.path()).is_empty());
}

#[cfg(unix)]
#[test]
fn spool_sets_owner_only_permissions_and_ignores_symlinks() {
    use std::os::unix::fs::PermissionsExt;

    let outer = tempfile::tempdir().unwrap();
    let spool_dir = outer.path().join("spool");
    write_spool(&spool_dir, "child-1", &launch_batch(2.0)).unwrap();

    let dir_mode = std::fs::symlink_metadata(&spool_dir)
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    let file_mode = std::fs::symlink_metadata(spool_dir.join("child-1.json"))
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(dir_mode, 0o700);
    assert_eq!(file_mode, 0o600);

    let outside = outer.path().join("outside.json");
    std::fs::write(&outside, serde_json::to_vec(&launch_batch(99.0)).unwrap()).unwrap();
    std::os::unix::fs::symlink(&outside, spool_dir.join("linked.json")).unwrap();

    let batches = drain_spool(&spool_dir);
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].samples[0].value, 2.0);
    assert!(outside.exists(), "target of symlink must not be touched");
}
