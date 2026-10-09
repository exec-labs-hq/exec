//! Existing duplicate-owner/orphan failures are recorded in the cutover review.
use exec_memoryd::MemoryConfig;
use std::{
    os::unix::fs::MetadataExt,
    path::Path,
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
fn spawn(data: &Path, home: &Path, notes: &Path) -> Running {
    Running(
        Command::new(env!("CARGO_BIN_EXE_exec-memoryd"))
            .args(["--data-dir"])
            .arg(data)
            .arg("--home-dir")
            .arg(home)
            .arg("--notes-root")
            .arg(notes)
            .arg("--parent-lifetime-stdin")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    )
}
fn wait_ready(child: &mut Running, data: &Path) {
    let socket = MemoryConfig::resolve_socket_dir(data).join("memory.sock");
    let end = Instant::now() + Duration::from_secs(10);
    while Instant::now() < end {
        assert!(
            child.0.try_wait().unwrap().is_none(),
            "daemon exited before readiness"
        );
        if socket.exists() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("daemon did not bind its query socket");
}
fn exits(child: &mut Running) -> bool {
    let end = Instant::now() + Duration::from_secs(4);
    while Instant::now() < end {
        if child.0.try_wait().unwrap().is_some() {
            return true;
        }
        thread::sleep(Duration::from_millis(20));
    }
    false
}
#[test]
fn competing_owner_cannot_replace_socket_or_touch_same_notes_from_another_profile() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    std::fs::create_dir(&home).unwrap();
    let data = temp.path().join("one");
    let notes = temp.path().join("notes");
    let mut first = spawn(&data, &home, &notes);
    wait_ready(&mut first, &data);
    let socket = MemoryConfig::resolve_socket_dir(&data).join("memory.sock");
    let inode = std::fs::metadata(&socket).unwrap().ino();
    let mut same = spawn(&data, &home, &notes);
    assert!(exits(&mut same), "second owner stayed alive");
    assert_eq!(inode, std::fs::metadata(&socket).unwrap().ino());
    let mut other = spawn(&temp.path().join("two"), &home, &notes);
    assert!(exits(&mut other), "shared-note owner stayed alive");
    assert!(first.0.try_wait().unwrap().is_none());
}
#[test]
fn closed_parent_lifetime_pipe_stops_child_and_releases_owner() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    std::fs::create_dir(&home).unwrap();
    let data = temp.path().join("data");
    let notes = temp.path().join("notes");
    let mut first = spawn(&data, &home, &notes);
    wait_ready(&mut first, &data);
    drop(first.0.stdin.take());
    assert!(exits(&mut first), "child outlived its parent pipe");
    let mut replacement = spawn(&data, &home, &notes);
    wait_ready(&mut replacement, &data);
    drop(replacement.0.stdin.take());
    assert!(exits(&mut replacement));
}
