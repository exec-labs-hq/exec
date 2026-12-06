//! Fake executables exercise process ownership without accessing device credentials.
//! They are POSIX shell scripts, so no interpreter lookup or slow startup can eat the short
//! deadlines these tests assert.
use super::*;
use std::{fs, os::unix::fs::PermissionsExt};

fn executable(root: &Path, source: &str) -> PathBuf {
    let file = root.join("fake-exec-mcp");
    fs::write(&file, format!("#!/bin/sh\n{source}")).unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
    file
}

#[test]
fn a_missing_helper_fails_without_retaining_an_owner() {
    let root = tempfile::tempdir().unwrap();
    let lane = Mutex::new(None);
    assert!(operate(
        &lane,
        &root.path().join("missing"),
        "mcp_test",
        Some(b"fake-secret"),
        Duration::from_secs(1)
    )
    .is_err());
    assert!(lane.lock().unwrap().is_none());
}

#[test]
fn helper_receives_only_public_arguments_and_a_private_stdin_pipe() {
    let root = tempfile::tempdir().unwrap();
    let (args, stdin) = (root.path().join("args"), root.path().join("stdin"));
    // Output is deliberately unusable and must never be captured or parsed.
    let relay = executable(
        root.path(),
        &format!(
            "printf '%s\\n' \"$@\" > '{}'\ncat > '{}'\necho 'fake helper stdout'\necho 'fake helper stderr' >&2\n",
            args.display(),
            stdin.display()
        ),
    );
    let lane = Mutex::new(None);
    operate(
        &lane,
        &relay,
        "mcp_test",
        Some(b"fake-secret"),
        Duration::from_secs(2),
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(&args).unwrap(),
        "--credential-write\nmcp_test\n"
    );
    assert_eq!(fs::read_to_string(&stdin).unwrap(), "fake-secret");
    operate(&lane, &relay, "mcp_test", None, Duration::from_secs(2)).unwrap();
    assert_eq!(
        fs::read_to_string(&args).unwrap(),
        "--credential-delete\nmcp_test\n"
    );
    assert_eq!(fs::read_to_string(&stdin).unwrap(), "");
    assert!(lane.lock().unwrap().is_none());
}

#[test]
fn a_stalled_helper_is_killed_reaped_and_its_fresh_item_cleanup_is_bounded() {
    let root = tempfile::tempdir().unwrap();
    let cleaned = root.path().join("cleanup");
    // `exec` makes the killed process the sleeper itself, so nothing is left running.
    let relay = executable(
        root.path(),
        &format!(
            "if [ \"$1\" = --credential-delete ]; then echo deleted > '{}'; else exec sleep 30; fi\n",
            cleaned.display()
        ),
    );
    let lane = Mutex::new(None);
    let start = Instant::now();
    assert!(operate(
        &lane,
        &relay,
        "mcp_test",
        Some(b"fake-secret"),
        Duration::from_millis(50)
    )
    .is_err());
    assert!(start.elapsed() < Duration::from_secs(2));
    assert!(
        lane.lock().unwrap().is_none(),
        "the owned child was confirmed exited and reaped"
    );
    // Cleanup has the same short deadline: a slow interpreter is killed too.
    // Whether it reached its device write is deliberately not assumed here.
    // `echo` ends the line, and the file exists only when the cleanup shell beat its deadline.
    if cleaned.exists() {
        assert_eq!(fs::read_to_string(cleaned).unwrap().trim_end(), "deleted");
    }
}
