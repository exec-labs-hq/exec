#![cfg(unix)]
#![allow(dead_code)]

// Alias only this test crate's std::fs boundary. The spool source is unchanged.
extern crate self as std;
extern crate std as real_std;
pub use real_std::*;

use exec_runtime_metrics::{Batch, Sample, APP_LAUNCHES_TOTAL};
use real_std::cell::RefCell;
use real_std::path::{Path, PathBuf};

pub const MAX_BATCH_SAMPLES: usize = exec_runtime_metrics::MAX_BATCH_SAMPLES;
mod fs_io {
    pub use exec_runtime_metrics::{sync_dir, write_private_atomic};
}
mod wire {
    pub use exec_runtime_metrics::{chunk_samples, Batch, VERSION};
}
#[path = "../src/spool.rs"]
mod spool;

enum Change {
    Symlink(PathBuf),
    LargeFile,
    GrowAfterOpen,
}
struct Injection {
    path: PathBuf,
    change: Change,
    fired: bool,
    bytes_read: usize,
    metadata_calls: usize,
}
thread_local! {
    static INJECTION: RefCell<Option<Injection>> = const { RefCell::new(None) };
}

pub mod fs {
    use super::{Change, INJECTION};
    pub use real_std::fs::*;
    use real_std::io::{self, Read};
    use real_std::os::unix::fs::OpenOptionsExt;
    use real_std::path::{Path, PathBuf};

    fn replace_path(state: &mut super::Injection, path: &Path) {
        match &state.change {
            Change::Symlink(target) => {
                real_std::fs::remove_file(path).unwrap();
                real_std::os::unix::fs::symlink(target, path).unwrap();
                state.fired = true;
            }
            Change::LargeFile => {
                real_std::fs::write(path, super::large_batch()).unwrap();
                state.fired = true;
            }
            Change::GrowAfterOpen => {}
        }
    }

    pub fn symlink_metadata(path: impl AsRef<Path>) -> io::Result<Metadata> {
        let path = path.as_ref();
        let metadata = real_std::fs::symlink_metadata(path)?;
        INJECTION.with(|slot| {
            let mut state = slot.borrow_mut();
            if let Some(state) = state.as_mut().filter(|s| s.path == path && !s.fired) {
                state.metadata_calls += 1;
                if state.metadata_calls < 2 {
                    return;
                }
                replace_path(state, path);
            }
        });
        Ok(metadata)
    }

    pub fn read(path: impl AsRef<Path>) -> io::Result<Vec<u8>> {
        let path = path.as_ref();
        INJECTION.with(|slot| {
            if let Some(state) = slot
                .borrow_mut()
                .as_mut()
                .filter(|s| s.path == path && !s.fired && matches!(s.change, Change::GrowAfterOpen))
            {
                real_std::fs::write(path, super::large_batch()).unwrap();
                state.fired = true;
            }
        });
        let bytes = real_std::fs::read(path)?;
        INJECTION.with(|slot| {
            if let Some(state) = slot.borrow_mut().as_mut() {
                state.bytes_read += bytes.len();
            }
        });
        Ok(bytes)
    }

    pub struct File(real_std::fs::File, PathBuf);
    impl File {
        pub fn open(path: impl AsRef<Path>) -> io::Result<Self> {
            Ok(Self(real_std::fs::File::open(&path)?, path.as_ref().into()))
        }
        pub fn metadata(&self) -> io::Result<Metadata> {
            let metadata = self.0.metadata()?;
            INJECTION.with(|slot| {
                if let Some(state) = slot.borrow_mut().as_mut().filter(|s| {
                    s.path == self.1 && !s.fired && matches!(s.change, Change::GrowAfterOpen)
                }) {
                    real_std::fs::write(&self.1, super::large_batch()).unwrap();
                    state.fired = true;
                }
            });
            Ok(metadata)
        }
    }
    impl Read for File {
        fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
            let count = self.0.read(bytes)?;
            INJECTION.with(|slot| {
                if let Some(state) = slot.borrow_mut().as_mut() {
                    state.bytes_read += count;
                }
            });
            Ok(count)
        }
    }
    pub struct OpenOptions(real_std::fs::OpenOptions);
    impl Default for OpenOptions {
        fn default() -> Self {
            Self::new()
        }
    }
    impl OpenOptions {
        pub fn new() -> Self {
            Self(real_std::fs::OpenOptions::new())
        }
        pub fn read(&mut self, read: bool) -> &mut Self {
            self.0.read(read);
            self
        }
        pub fn open(&self, path: impl AsRef<Path>) -> io::Result<File> {
            let path = path.as_ref();
            INJECTION.with(|slot| {
                if let Some(state) = slot
                    .borrow_mut()
                    .as_mut()
                    .filter(|s| s.path == path && !s.fired)
                {
                    replace_path(state, path);
                }
            });
            Ok(File(self.0.open(path)?, path.into()))
        }
    }
    impl OpenOptionsExt for OpenOptions {
        fn mode(&mut self, mode: u32) -> &mut Self {
            self.0.mode(mode);
            self
        }
        fn custom_flags(&mut self, flags: i32) -> &mut Self {
            self.0.custom_flags(flags);
            self
        }
    }
}

fn batch() -> Vec<u8> {
    serde_json::to_vec(&Batch::new(vec![Sample {
        name: APP_LAUNCHES_TOTAL.into(),
        labels: Default::default(),
        value: 1.0,
        buckets: vec![],
        sum: 0.0,
    }]))
    .unwrap()
}
fn large_batch() -> Vec<u8> {
    let mut bytes = batch();
    bytes.resize(spool::SPOOL_MAX_BYTES as usize + 4096, b' ');
    bytes
}
fn inject(path: &Path, change: Change) {
    INJECTION.with(|slot| {
        *slot.borrow_mut() = Some(Injection {
            path: path.into(),
            change,
            fired: false,
            bytes_read: 0,
            metadata_calls: 0,
        })
    });
}
fn assert_rejected(change: Change, pending: bool) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pending.json");
    real_std::fs::write(&path, batch()).unwrap();
    inject(&path, change);
    let accepted = if pending {
        usize::from(spool::load_pending(&path).is_some())
    } else {
        spool::drain_spool(dir.path()).len()
    };
    let state = INJECTION.with(|slot| slot.borrow_mut().take().unwrap());
    assert!(state.fired, "race injection must run");
    assert!(
        state.bytes_read <= spool::SPOOL_MAX_BYTES as usize + 1,
        "read must stop at the byte limit, got {}",
        state.bytes_read
    );
    assert_eq!(accepted, 0, "unsafe replacement must not be parsed");
}

#[test]
fn spool_open_does_not_follow_a_link_swapped_after_metadata() {
    let outside = tempfile::NamedTempFile::new().unwrap();
    real_std::fs::write(outside.path(), batch()).unwrap();
    assert_rejected(Change::Symlink(outside.path().into()), false);
}
#[test]
fn pending_open_does_not_follow_a_link_swapped_after_metadata() {
    let outside = tempfile::NamedTempFile::new().unwrap();
    real_std::fs::write(outside.path(), batch()).unwrap();
    assert_rejected(Change::Symlink(outside.path().into()), true);
}
#[test]
fn spool_checks_the_open_file_size_after_metadata_swap() {
    assert_rejected(Change::LargeFile, false);
}
#[test]
fn spool_bounds_reads_when_the_open_file_grows() {
    assert_rejected(Change::GrowAfterOpen, false);
}
