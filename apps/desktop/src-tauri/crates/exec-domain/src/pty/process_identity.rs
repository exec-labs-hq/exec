//! OS process birth and liveness, independent of the shared terminal map.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ProcessIdentity {
    pid: u32,
    started: (u64, u64),
}
impl ProcessIdentity {
    pub(super) fn capture(pid: u32) -> Option<Self> {
        Some(Self {
            pid,
            started: started(pid)?,
        })
    }
    #[cfg(test)]
    pub(super) fn stale_birth(self) -> Self {
        Self {
            started: (0, 0),
            ..self
        }
    }
    pub(super) fn pid(self) -> u32 {
        self.pid
    }
    pub(super) fn is_live(self) -> bool {
        started(self.pid) == Some(self.started)
    }
}

#[cfg(target_os = "macos")]
fn started(pid: u32) -> Option<(u64, u64)> {
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of_val(&info) as i32;
    // SAFETY: the live output struct has exactly the size passed to the OS.
    let received = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdinfo).cast(),
            size,
        )
    };
    (received == size && info.pbi_pid == pid && info.pbi_status != libc::SZOMB)
        .then_some((info.pbi_start_tvsec, info.pbi_start_tvusec))
}
#[cfg(any(target_os = "linux", target_os = "android"))]
fn started(pid: u32) -> Option<(u64, u64)> {
    let text = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The command can contain spaces and ')'; fields after the last ')' start at state.
    let fields: Vec<_> = text.rsplit_once(')')?.1.split_whitespace().collect();
    if matches!(*fields.first()?, "Z" | "X" | "x") {
        return None;
    }
    Some((fields.get(19)?.parse().ok()?, 0))
}
#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "android")))]
fn started(_: u32) -> Option<(u64, u64)> {
    None
}

#[cfg(all(
    test,
    any(target_os = "macos", target_os = "linux", target_os = "android")
))]
mod tests {
    use super::*;
    #[test]
    fn birth_identity_rejects_a_reused_pid_and_an_exited_child() {
        let own = ProcessIdentity::capture(std::process::id()).unwrap();
        assert!(own.is_live());
        let altered = ProcessIdentity {
            started: (own.started.0.wrapping_add(1), own.started.1),
            ..own
        };
        assert!(
            !altered.is_live(),
            "same PID with another birth never inherits authority"
        );
        let mut child = std::process::Command::new("/usr/bin/python3")
            .args(["-c", "import sys;sys.stdin.buffer.readline()"])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let identity = ProcessIdentity::capture(child.id()).unwrap();
        assert!(identity.is_live());
        drop(child.stdin.take());
        child.wait().unwrap();
        assert!(!identity.is_live());
    }
}
