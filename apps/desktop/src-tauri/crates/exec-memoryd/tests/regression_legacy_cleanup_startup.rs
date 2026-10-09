//! A retired-storage entry that cannot be removed must never keep memory from starting.
use exec_memoryd::MemoryConfig;
use std::{
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

struct Running(Child);
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn unremovable_legacy_backup_does_not_block_startup_and_is_never_followed() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    let data = temp.path().join("data");
    let external = temp.path().join("external");
    for dir in [&home, &data, &external] {
        std::fs::create_dir(dir).unwrap();
    }
    std::fs::write(external.join("keep"), "user data").unwrap();
    std::os::unix::fs::symlink(&external, data.join("backups")).unwrap();
    let mut child = Running(
        Command::new(env!("CARGO_BIN_EXE_exec-memoryd"))
            .arg("--data-dir")
            .arg(&data)
            .arg("--home-dir")
            .arg(&home)
            .arg("--notes-root")
            .arg(temp.path().join("notes"))
            .arg("--parent-lifetime-stdin")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let socket = MemoryConfig::resolve_socket_dir(&data).join("memory.sock");
    let end = Instant::now() + Duration::from_secs(10);
    while !socket.exists() {
        assert!(
            child.0.try_wait().unwrap().is_none(),
            "legacy cleanup failure stopped the daemon"
        );
        assert!(Instant::now() < end, "daemon did not become ready");
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(std::fs::read(external.join("keep")).unwrap(), b"user data");
    assert!(!data.join(".legacy-cleanup-complete").exists());
}
