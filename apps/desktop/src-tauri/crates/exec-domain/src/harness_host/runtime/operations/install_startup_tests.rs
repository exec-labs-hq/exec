use super::*;
use std::os::unix::fs::PermissionsExt;

#[tokio::test]
async fn a_slow_login_shell_can_start_after_five_seconds() {
    let prepared = persist(b"#!/bin/sh\nexit 0\n".to_vec()).await.unwrap();
    let path = prepared.0.path().to_path_buf();
    let delayed_path = path.clone();
    let marker = async move {
        tokio::time::sleep(Duration::from_millis(5_100)).await;
        tokio::fs::write(delayed_path.join("started"), b"").await
    };
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let (handoff, marker) = tokio::join!(prepared.handoff(deadline), marker);
    assert!(
        handoff.is_ok(),
        "a slow shell must retain the queued installer"
    );
    marker.unwrap();
    tokio::fs::remove_dir_all(path).await.unwrap();
}

#[tokio::test]
async fn cleanup_during_start_confirmation_cannot_remove_the_vendors_open_input() {
    let fixture = tempfile::tempdir().unwrap();
    let interpreter = fixture.path().join("delayed-interpreter");
    tokio::fs::write(&interpreter, "#!/bin/sh\nsleep 0.1\nexec /bin/sh \"$1\"\n")
        .await
        .unwrap();
    std::fs::set_permissions(&interpreter, std::fs::Permissions::from_mode(0o700)).unwrap();
    let prepared = persist(b"#!/bin/sh\nprintf 'vendor input survived'\n".to_vec())
        .await
        .unwrap();
    let marker = prepared.0.path().join("started");
    let child = tokio::process::Command::new("/bin/bash")
        .args(prepared.arguments(interpreter.to_str().unwrap()))
        .stdout(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        while !marker.exists() {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    })
    .await
    .unwrap();
    drop(prepared);
    let output = tokio::time::timeout(Duration::from_secs(2), child.wait_with_output())
        .await
        .unwrap()
        .unwrap();
    assert!(
        output.status.success(),
        "a started runner keeps its input open"
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("vendor input survived"));
}
