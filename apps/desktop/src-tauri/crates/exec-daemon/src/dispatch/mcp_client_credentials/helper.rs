//! A single bounded child owns device credential work. Never capture its output.
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
const DELETE_TIMEOUT: Duration = Duration::from_millis(250);
const REAP_GRACE: Duration = Duration::from_millis(250);
static LANE: Mutex<Option<Pending>> = Mutex::new(None);

// A killed child which has not confirmed exit still owns this lane. A later
// request can reap it and remove its fresh item, but cannot start another writer.
struct Pending {
    child: Child,
    cleanup: Option<(PathBuf, String)>,
}

pub(super) fn write(relay: &Path, id: &str, secret: &str) -> Result<(), ()> {
    if secret.is_empty() || secret.len() > 256 || !secret.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(());
    }
    operate(&LANE, relay, id, Some(secret.as_bytes()), WRITE_TIMEOUT)
}

pub(super) fn delete(relay: &Path, id: &str) {
    let _ = operate(&LANE, relay, id, None, DELETE_TIMEOUT);
}

fn operate(
    lane: &Mutex<Option<Pending>>,
    relay: &Path,
    id: &str,
    secret: Option<&[u8]>,
    timeout: Duration,
) -> Result<(), ()> {
    if !exec_mcp_protocol::external::valid_id(id) {
        return Err(());
    }
    let mut owner = lane.try_lock().map_err(|_| ())?;
    if let Some(pending) = owner.as_mut() {
        if pending.child.try_wait().map_err(|_| ())?.is_none() {
            return Err(());
        }
        let cleanup = pending.cleanup.take();
        *owner = None;
        if let Some((path, account)) = cleanup {
            let _ = run(&mut owner, &path, &account, None, DELETE_TIMEOUT);
            if owner.is_some() {
                return Err(());
            }
        }
    }
    let result = run(&mut owner, relay, id, secret, timeout);
    if result.is_err() && secret.is_some() && owner.is_none() {
        // A failed or expired write can still have created its fresh item.
        // The same executable removes it, under the same bounded lane.
        let _ = run(&mut owner, relay, id, None, DELETE_TIMEOUT);
    }
    result
}

fn run(
    owner: &mut Option<Pending>,
    relay: &Path,
    id: &str,
    secret: Option<&[u8]>,
    timeout: Duration,
) -> Result<(), ()> {
    let flag = if secret.is_some() {
        "--credential-write"
    } else {
        "--credential-delete"
    };
    let mut child = Command::new(relay)
        .args([flag, id])
        .stdin(if secret.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ())?;
    let deadline = Instant::now() + timeout;
    // At most 256 bytes fit in the private OS pipe even if a broken helper
    // never reads it. Taking/dropping stdin sends EOF before waiting for exit.
    let sent = secret.is_none_or(|bytes| {
        child
            .stdin
            .take()
            .is_some_and(|mut pipe| pipe.write_all(bytes).is_ok())
    });
    if sent {
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return if status.success() { Ok(()) } else { Err(()) },
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(5))
                }
                _ => break,
            }
        }
    }
    let _ = child.kill();
    let until = Instant::now() + REAP_GRACE;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return Err(()),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(5)),
            _ => {
                *owner = Some(Pending {
                    child,
                    cleanup: secret.map(|_| (relay.to_owned(), id.to_owned())),
                });
                return Err(());
            }
        }
    }
}

#[cfg(all(test, unix))]
#[path = "tests.rs"]
mod tests;
