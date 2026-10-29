use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::{symlink, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::thread;

use super::*;

#[test]
fn native_notice_refuses_authority_paths_and_unsafe_copy() {
    for id in ["", "../notice", "user:notice", "id?run=run", "☂"] {
        assert!(NativeNotice::new(id, "Exec needs you", "Open the Run page.").is_err());
    }
    for text in [
        "/Users/ada/project",
        "Bearer secret",
        "https://user:pass@example.test",
        "ghp_secret",
        "sk-test",
        "first\nsecond",
        "access_token=secret",
    ] {
        assert!(NativeNotice::new("notice-1", "Exec", text).is_err());
    }
    assert!(NativeNotice::new("notice-1", "Exec", &"x".repeat(121)).is_err());
    let notice = NativeNotice::new(
        "notice_1",
        "Exec needs you",
        "A question needs your answer.",
    )
    .unwrap();
    let value = serde_json::to_value(notice).unwrap();
    assert_eq!(value.as_object().unwrap().len(), 4);
    assert_eq!(value["noticeId"], "notice_1");
}

#[test]
fn private_runtime_refuses_a_symlink_before_creating_any_child() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let target = root.join("target");
    std::fs::create_dir(&target).unwrap();
    let link = root.join("link");
    symlink(&target, &link).unwrap();
    assert_eq!(
        io::private_runtime(&link.join("new")),
        Err(NativeNotificationError::Unavailable)
    );
    assert!(
        !target.join("new").exists(),
        "validation must precede mutation"
    );
}

#[test]
fn private_runtime_rejects_public_directory_and_creates_private_directory() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let private = root.join("private");
    io::private_runtime(&private).unwrap();
    assert_eq!(
        std::fs::metadata(&private).unwrap().permissions().mode() & 0o777,
        0o700
    );
    std::fs::set_permissions(&private, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(
        io::private_runtime(&private),
        Err(NativeNotificationError::Unavailable)
    );
}

#[test]
fn socket_validation_refuses_regular_files_and_public_sockets() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("socket");
    std::fs::write(&path, "not a socket").unwrap();
    assert!(io::connect(&path).is_err());
    std::fs::remove_file(&path).unwrap();
    let _listener = UnixListener::bind(&path).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o666)).unwrap();
    assert!(io::connect(&path).is_err());
}

#[test]
fn only_an_explicit_submission_ack_is_success_and_one_frame_is_sent() {
    for (reply, expected) in [
        (b"{\"status\":\"submitted\"}\n".as_slice(), true),
        (b"{\"status\":\"unavailable\"}\n", false),
        (b"{}\n", false),
        (b"bad\n", false),
    ] {
        let (mut client, server) = UnixStream::pair().unwrap();
        let response = reply.to_vec();
        let worker = thread::spawn(move || {
            let mut reader = BufReader::new(server);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert_eq!(line, "{\"noticeId\":\"notice-1\"}\n");
            reader.get_mut().write_all(&response).unwrap();
        });
        assert_eq!(
            io::submit(&mut client, b"{\"noticeId\":\"notice-1\"}").is_ok(),
            expected
        );
        worker.join().unwrap();
    }
}

#[test]
fn oversized_or_closed_ack_fails_without_a_retry() {
    let (mut client, mut server) = UnixStream::pair().unwrap();
    let worker = thread::spawn(move || {
        let mut reader = BufReader::new(&mut server);
        let mut frame = String::new();
        reader.read_line(&mut frame).unwrap();
        server.write_all(&[b'x'; 257]).unwrap();
    });
    assert_eq!(
        io::submit(&mut client, b"{}"),
        Err(NativeNotificationError::Unavailable)
    );
    worker.join().unwrap();
    let (mut client, server) = UnixStream::pair().unwrap();
    drop(server);
    assert_eq!(
        io::submit(&mut client, b"{}"),
        Err(NativeNotificationError::Unavailable)
    );
}

#[test]
fn unsigned_same_user_is_not_an_authenticated_helper() {
    let (client, _server) = UnixStream::pair().unwrap();
    assert_eq!(
        peer::verify_stream(&client),
        Err(NativeNotificationError::Unavailable)
    );
}

#[test]
fn busy_client_refuses_work_without_queuing() {
    let client = NativeNotificationClient::with_test_connections(Vec::new());
    let _guard = client.admission.lock().unwrap();
    let notice = NativeNotice::new("notice-1", "Exec", "Open the Run page.").unwrap();
    assert_eq!(
        client.deliver_notice(&notice),
        Err(NativeNotificationError::Busy)
    );
}

#[test]
fn missing_ack_has_a_finite_wait() {
    let (mut client, server) = UnixStream::pair().unwrap();
    let start = std::time::Instant::now();
    assert_eq!(
        io::submit(&mut client, b"{}"),
        Err(NativeNotificationError::Unavailable)
    );
    assert!(start.elapsed() >= std::time::Duration::from_secs(4));
    assert!(start.elapsed() < std::time::Duration::from_secs(15));
    drop(server);
}

#[test]
fn readiness_is_explicit_strict_and_carries_no_notice_or_account_payload() {
    for (reply, expected) in [
        (
            b"{\"status\":\"ready\"}\n".as_slice(),
            Ok(NotificationReadiness::Ready),
        ),
        (
            b"{\"status\":\"pending\"}\n",
            Ok(NotificationReadiness::Pending),
        ),
        (
            b"{\"status\":\"denied\"}\n",
            Ok(NotificationReadiness::Denied),
        ),
        (
            b"{\"status\":\"unavailable\"}\n",
            Err(NativeNotificationError::Unavailable),
        ),
        (
            b"{\"status\":\"submitted\"}\n",
            Err(NativeNotificationError::Unavailable),
        ),
        (
            b"{\"status\":\"ready\",\"token\":\"extra\"}\n",
            Err(NativeNotificationError::Unavailable),
        ),
        (
            b"{\"status\":true}\n",
            Err(NativeNotificationError::Unavailable),
        ),
        (
            b"{\"status\":\"ready\"}\n{}\n",
            Err(NativeNotificationError::Unavailable),
        ),
    ] {
        let (connection, server) = UnixStream::pair().unwrap();
        let response = reply.to_vec();
        let worker = thread::spawn(move || {
            let mut reader = BufReader::new(server);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert_eq!(line, "{\"version\":1,\"request\":\"readiness\"}\n");
            reader.get_mut().write_all(&response).unwrap();
        });
        let client = NativeNotificationClient::with_test_connections(vec![connection]);
        assert_eq!(client.authorization_readiness(), expected);
        worker.join().unwrap();
    }
}

#[test]
fn oversized_readiness_reply_cannot_admit_a_claim() {
    let (mut client, server) = UnixStream::pair().unwrap();
    let worker = thread::spawn(move || {
        let mut reader = BufReader::new(server);
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        reader.get_mut().write_all(&[b'x'; 257]).unwrap();
    });
    assert_eq!(
        io::readiness(&mut client),
        Err(NativeNotificationError::Unavailable)
    );
    worker.join().unwrap();
}
