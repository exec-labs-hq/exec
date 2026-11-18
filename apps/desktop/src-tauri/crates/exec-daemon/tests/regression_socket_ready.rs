//! A socket file that exists is not a server that is ready: between `bind` and `listen` it refuses.

mod support;

use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::time::Duration;

use support::socket_ready::wait_until_listening;

/// A Unix socket that is bound (so the file exists) but not yet listening, like a server that has
/// been descheduled between the two calls.
fn bound_not_listening(path: &std::path::Path) -> OwnedFd {
    // SAFETY: plain socket calls on a descriptor owned by the returned `OwnedFd`.
    unsafe {
        let fd = libc::socket(libc::AF_UNIX, libc::SOCK_STREAM, 0);
        assert!(fd >= 0);
        let owned = OwnedFd::from_raw_fd(fd);
        let mut address: libc::sockaddr_un = std::mem::zeroed();
        address.sun_family = libc::AF_UNIX as libc::sa_family_t;
        let bytes = path.as_os_str().as_bytes();
        for (slot, byte) in address.sun_path.iter_mut().zip(bytes) {
            *slot = *byte as libc::c_char;
        }
        let bound = libc::bind(
            owned.as_raw_fd(),
            (&raw const address).cast(),
            std::mem::size_of::<libc::sockaddr_un>() as libc::socklen_t,
        );
        assert_eq!(bound, 0, "bind");
        owned
    }
}

#[tokio::test]
async fn a_bound_socket_is_not_ready_until_it_listens() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.sock");
    let socket = bound_not_listening(&path);
    // The old readiness check passes here, and a connect is refused.
    assert!(path.exists());
    assert!(tokio::net::UnixStream::connect(&path).await.is_err());
    assert!(!wait_until_listening(&path, 5).await);

    let raw = socket.as_raw_fd();
    let listener = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(60));
        // SAFETY: `raw` stays open for the life of `socket`, which outlives this thread's join.
        assert_eq!(unsafe { libc::listen(raw, 8) }, 0);
    });
    assert!(wait_until_listening(&path, 100).await);
    listener.join().unwrap();
}
