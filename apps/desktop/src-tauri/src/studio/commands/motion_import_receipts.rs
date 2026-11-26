//! Bounded completed receipts and exclusive claims for accepted motion imports.
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};

use serde_json::Value;

use crate::studio::checked_file::Identity;

const MAX_RECEIPT_ENTRIES: usize = 64;
const MAX_RECEIPT_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct Key {
    pub(super) epoch: u64,
    pub(super) thread: String,
    pub(super) request: String,
}

static LEDGER: LazyLock<Mutex<Ledger>> = LazyLock::new(|| Mutex::new(Ledger::default()));

fn ledger() -> MutexGuard<'static, Ledger> {
    LEDGER.lock().unwrap_or_else(|error| error.into_inner())
}

/// The owner keeps its claim through the final rename and receipt insertion.
pub(super) struct Reservation {
    key: Key,
    binding: String,
}

impl Reservation {
    pub(super) fn record(&self, result: &Value, project: PathBuf) {
        ledger().store(
            self.key.clone(),
            self.binding.clone(),
            result.clone(),
            project,
        );
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        ledger().inflight.remove(&self.key);
    }
}

pub(super) enum Reserved {
    Cached(Value),
    Owner(Reservation),
    Busy,
    Conflict,
}

pub(super) fn reserve(key: Key, binding: String) -> Reserved {
    let mut ledger = ledger();
    if let Some(active) = ledger.inflight.get(&key) {
        return if *active == binding {
            Reserved::Busy
        } else {
            Reserved::Conflict
        };
    }
    if let Some(entry) = ledger.get(&key) {
        return if entry.binding == binding {
            Reserved::Cached(entry.result.clone())
        } else {
            Reserved::Conflict
        };
    }
    ledger.inflight.insert(key.clone(), binding.clone());
    Reserved::Owner(Reservation { key, binding })
}

struct Receipt {
    key: Key,
    binding: String,
    result: Value,
    project: PathBuf,
    identity: Identity,
    bytes: usize,
}

#[derive(Default)]
struct Ledger {
    inflight: HashMap<Key, String>,
    receipts: VecDeque<Receipt>,
    bytes: usize,
}

fn directory_id(path: &Path) -> Option<Identity> {
    let meta = path.symlink_metadata().ok()?;
    meta.is_dir().then(|| Identity::of(&meta).ok()).flatten()
}

impl Ledger {
    fn get(&mut self, key: &Key) -> Option<&Receipt> {
        let index = self.receipts.iter().position(|entry| entry.key == *key)?;
        let entry = &self.receipts[index];
        if directory_id(&entry.project) == Some(entry.identity) {
            return self.receipts.get(index);
        }
        self.remove(index);
        None
    }

    fn remove(&mut self, index: usize) {
        if let Some(entry) = self.receipts.remove(index) {
            self.bytes -= entry.bytes;
        }
    }

    fn store(&mut self, key: Key, binding: String, result: Value, project: PathBuf) {
        let Some(identity) = directory_id(&project) else {
            return;
        };
        let bytes = key.thread.len()
            + key.request.len()
            + binding.len()
            + project.as_os_str().len()
            + serde_json::to_vec(&result).map_or(MAX_RECEIPT_BYTES, |value| value.len());
        if bytes > MAX_RECEIPT_BYTES {
            return;
        }
        if let Some(index) = self.receipts.iter().position(|entry| entry.key == key) {
            self.remove(index);
        }
        while self.receipts.len() >= MAX_RECEIPT_ENTRIES || self.bytes + bytes > MAX_RECEIPT_BYTES {
            self.remove(0);
        }
        self.bytes += bytes;
        self.receipts.push_back(Receipt {
            key,
            binding,
            result,
            project,
            identity,
            bytes,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("motion-receipts-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn key(request: &str) -> Key {
        Key {
            epoch: 1,
            thread: "test".into(),
            request: request.into(),
        }
    }

    #[test]
    fn one_owner_settles_a_request_bound_to_the_original_source() {
        let dir = Fixture::new();
        let key = key("req_resv0001");
        let Reserved::Owner(owner) = reserve(key.clone(), "source".into()) else {
            panic!("expected owner")
        };
        assert!(matches!(
            reserve(key.clone(), "source".into()),
            Reserved::Busy
        ));
        assert!(matches!(
            reserve(key.clone(), "other".into()),
            Reserved::Conflict
        ));
        let receipt = json!({"kind": "project", "slug": "demo"});
        owner.record(&receipt, dir.0.clone());
        drop(owner);
        assert!(
            matches!(reserve(key.clone(), "source".into()), Reserved::Cached(result) if result == receipt)
        );
        assert!(matches!(reserve(key, "other".into()), Reserved::Conflict));
    }

    #[test]
    fn receipt_cache_bounds_bytes_and_invalidates_an_inode_replacement() {
        let dir = Fixture::new();
        let project = dir.0.join("video");
        std::fs::create_dir(&project).unwrap();
        let mut ledger = Ledger::default();
        let original = key("original");
        ledger.store(
            original.clone(),
            "source".into(),
            json!({"a": true}),
            project.clone(),
        );
        assert!(ledger.get(&original).is_some());
        std::fs::rename(&project, dir.0.join("former")).unwrap();
        std::fs::create_dir(&project).unwrap();
        assert!(ledger.get(&original).is_none());
        assert_eq!(ledger.bytes, 0);
        for index in 0..MAX_RECEIPT_ENTRIES + 1 {
            ledger.store(
                key(&index.to_string()),
                "source".into(),
                json!({}),
                project.clone(),
            );
        }
        assert_eq!(ledger.receipts.len(), MAX_RECEIPT_ENTRIES);
        assert!(ledger.bytes <= MAX_RECEIPT_BYTES);
    }
}
