//! Bounded birth-identity tracking for one private daemon and its observed descendants.
use crate::pty::process_identity::ProcessIdentity;
use std::os::{fd::AsRawFd, unix::net::UnixStream};

#[derive(Default)]
pub(in crate::pty) struct OwnedProcesses {
    daemon: Option<ProcessIdentity>,
    processes: Vec<ProcessIdentity>,
}
impl OwnedProcesses {
    pub(super) fn observe(&mut self, stream: &UnixStream) -> Result<(), ()> {
        let identity = ProcessIdentity::capture(peer_pid(stream).ok_or(())?).ok_or(())?;
        if self.daemon.is_some_and(|current| current != identity) {
            return Err(());
        }
        self.daemon = Some(identity);
        if !self.processes.contains(&identity) {
            self.processes.push(identity);
        }
        self.refresh()
    }
    pub(super) fn identified(&self) -> bool {
        self.daemon.is_some()
    }
    pub(super) fn stopped(&mut self) -> Result<bool, ()> {
        self.refresh()?;
        Ok(self.identified() && self.processes.iter().all(|process| !process.is_live()))
    }
    fn refresh(&mut self) -> Result<(), ()> {
        let mut index = 0;
        while index < self.processes.len() {
            let parent = self.processes[index];
            index += 1;
            if !parent.is_live() {
                continue;
            }
            for pid in children(parent.pid())? {
                if let Some(child) = ProcessIdentity::capture(pid) {
                    if !self.processes.contains(&child) {
                        if self.processes.len() >= 256 {
                            return Err(());
                        }
                        self.processes.push(child);
                    }
                }
            }
        }
        Ok(())
    }
}
#[cfg(target_os = "macos")]
fn peer_pid(stream: &UnixStream) -> Option<u32> {
    let mut pid: libc::pid_t = 0;
    let mut size = std::mem::size_of_val(&pid) as libc::socklen_t;
    // SAFETY: output locals have exactly the supplied sizes.
    let result = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            (&mut pid as *mut libc::pid_t).cast(),
            &mut size,
        )
    };
    (result == 0 && pid > 0 && size as usize == std::mem::size_of_val(&pid)).then_some(pid as u32)
}
#[cfg(any(target_os = "linux", target_os = "android"))]
fn peer_pid(stream: &UnixStream) -> Option<u32> {
    let mut value: libc::ucred = unsafe { std::mem::zeroed() };
    let mut size = std::mem::size_of_val(&value) as libc::socklen_t;
    // SAFETY: output locals have exactly the supplied sizes.
    let result = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&mut value as *mut libc::ucred).cast(),
            &mut size,
        )
    };
    (result == 0 && value.pid > 0).then_some(value.pid as u32)
}
#[cfg(target_os = "macos")]
fn children(parent: u32) -> Result<Vec<u32>, ()> {
    let mut values = [0i32; 257];
    // SAFETY: the output array is live with the supplied byte capacity.
    let count = unsafe {
        libc::proc_listchildpids(
            parent as i32,
            values.as_mut_ptr().cast(),
            std::mem::size_of_val(&values) as i32,
        )
    };
    if count < 0 || count as usize >= values.len() {
        return Err(());
    }
    Ok(values[..count as usize]
        .iter()
        .filter_map(|pid| (*pid > 0).then_some(*pid as u32))
        .collect())
}
#[cfg(any(target_os = "linux", target_os = "android"))]
fn children(parent: u32) -> Result<Vec<u32>, ()> {
    use std::io::Read;
    // Linux assigns child lists to the spawning thread, which can be a Tokio worker.
    let tasks = match std::fs::read_dir(format!("/proc/{parent}/task")) {
        Ok(tasks) => tasks,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(_) => return Err(()),
    };
    let mut found = std::collections::BTreeSet::new();
    for (index, task) in tasks.enumerate() {
        if index >= 256 {
            return Err(());
        }
        let task = task.map_err(|_| ())?;
        let file = match std::fs::File::open(task.path().join("children")) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(()),
        };
        let mut text = String::new();
        file.take(8193).read_to_string(&mut text).map_err(|_| ())?;
        if text.len() > 8192 {
            return Err(());
        }
        for value in text.split_whitespace() {
            found.insert(value.parse().map_err(|_| ())?);
            if found.len() > 256 {
                return Err(());
            }
        }
    }
    Ok(found.into_iter().collect())
}
#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "android")))]
fn peer_pid(_: &UnixStream) -> Option<u32> {
    None
}
#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "android")))]
fn children(_: u32) -> Result<Vec<u32>, ()> {
    Err(())
}
