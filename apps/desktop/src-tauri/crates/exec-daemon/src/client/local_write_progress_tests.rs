//! Progress on a large frame must not keep extending its original write budget.
use super::local_write_tests::Peer;
use super::*;
use std::io::Read;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

#[test]
fn local_session_publication_budget_is_not_renewed_by_slow_progress() {
    let peer = Peer::connected();
    let mut socket = peer._peer.as_ref().unwrap().try_clone().unwrap();
    socket
        .set_read_timeout(Some(Duration::from_millis(50)))
        .unwrap();
    let progress = Arc::new(AtomicUsize::new(0));
    let drained = progress.clone();
    let reader = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut bytes = [0; 4096];
        while Instant::now() < deadline {
            match socket.read(&mut bytes) {
                Ok(0) => break,
                Ok(count) => {
                    drained.fetch_add(count, Ordering::Relaxed);
                }
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                Err(_) => break,
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    });
    let principal = crate::wire::WirePrincipal {
        user_id: "test-user".into(),
        user: Some(exec_domain::store::PublicUser {
            id: "test-user".into(),
            email: "test@example.invalid".into(),
            email_verified: true,
            display_name: "x".repeat(4 * 1024 * 1024),
            given_name: String::new(),
            family_name: String::new(),
            avatar_url: String::new(),
        }),
        organization_id: None,
        organization_role: None,
    };
    let (sent, received) = std::sync::mpsc::channel();
    let client = peer.client.clone();
    let writer = std::thread::spawn(move || {
        let _ = sent.send(client.update_session(1, Some(principal)));
    });
    let completed = received.recv_timeout(Duration::from_secs(4));
    peer.client.close();
    drop(peer);
    reader.join().unwrap();
    if completed.is_ok() {
        writer.join().unwrap();
    }
    assert!(
        progress.load(Ordering::Relaxed) > 0,
        "the peer must make real socket progress"
    );
    assert!(
        completed.is_ok(),
        "partial progress must not renew the publication deadline"
    );
    assert!(completed.unwrap().is_err());
}
