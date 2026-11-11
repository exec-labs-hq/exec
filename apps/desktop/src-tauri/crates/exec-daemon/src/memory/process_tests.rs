//! Unit-runtime launches must keep notes and source scanning inside their fixture.
use super::process::MemorySupervisor;
use std::{fs, os::unix::fs::PermissionsExt, sync::Arc, time::Duration};

#[tokio::test]
async fn unit_child_launch_isolates_notes_and_home_without_changing_owner_arguments() {
    let root = tempfile::tempdir().unwrap();
    let binary = root.path().join("record-arguments");
    fs::write(
        &binary,
        // Publish by rename: the shell creates a redirect target before it writes, so polling for
        // existence alone can read a partial argument list.
        "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$2/arguments.tmp\" && mv \"$2/arguments.tmp\" \"$2/arguments\"\nsleep 5\n",
    )
    .unwrap();
    fs::set_permissions(&binary, fs::Permissions::from_mode(0o755)).unwrap();
    let supervisor = Arc::new(
        // Readiness is not under test: the child never reports healthy, so a long budget keeps the
        // supervisor from killing it while this test is still observing its arguments.
        MemorySupervisor::with_config(root.path(), binary, Duration::from_secs(20)).unwrap(),
    );
    let start = tokio::spawn({
        let supervisor = supervisor.clone();
        async move { supervisor.start().await }
    });
    let recorded = root.path().join("memory/arguments");
    // Fail with the supervisor's own error if the launch ends before the child publishes anything,
    // instead of timing out blind on a file that can no longer appear.
    tokio::time::timeout(Duration::from_secs(30), async {
        while !recorded.exists() {
            assert!(
                !start.is_finished(),
                "memory launch ended before the child recorded its arguments"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("child never recorded its arguments");
    let arguments = fs::read_to_string(recorded).unwrap();
    supervisor.stop();
    // Readiness never completes for this fake child; the launch is abandoned, not waited out.
    start.abort();
    let _ = start.await;
    let args = arguments.lines().collect::<Vec<_>>();
    assert_eq!(args[0], "--data-dir");
    assert_eq!(args[2], "--owner-token");
    assert!(uuid::Uuid::parse_str(args[3]).is_ok());
    let notes = args
        .iter()
        .position(|arg| *arg == "--notes-root")
        .expect("unit launch must override the user's notes root");
    let home = args
        .iter()
        .position(|arg| *arg == "--home-dir")
        .expect("unit launch must override source scanning's home");
    assert_eq!(
        std::path::Path::new(args[notes + 1]),
        root.path().join("memory/notes")
    );
    assert_eq!(
        std::path::Path::new(args[home + 1]),
        root.path().join("memory/home")
    );
}
