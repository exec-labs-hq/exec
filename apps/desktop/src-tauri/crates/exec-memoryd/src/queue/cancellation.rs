//! In-memory cancellation registry for background sync and ingestion jobs.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};

type CancellationEntry = (Option<String>, Arc<AtomicBool>);
type TokenMap = Arc<RwLock<HashMap<String, CancellationEntry>>>;

#[derive(Clone, Default)]
pub struct CancellationRegistry {
    tokens: TokenMap,
}

impl CancellationRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a cancellation token for an active job.
    pub fn register(&self, job_id: &str, source_id: Option<&str>) -> Arc<AtomicBool> {
        let token = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.tokens.write() {
            // Bound size to at most 100 items by pruning cancelled or stale tokens
            if map.len() > 100 {
                map.retain(|_, (_, tok)| !tok.load(Ordering::SeqCst));
            }
            map.insert(
                job_id.to_string(),
                (source_id.map(ToString::to_string), token.clone()),
            );
        }
        token
    }

    /// Unregisters a job when its execution completes or fails.
    pub fn unregister(&self, job_id: &str) {
        if let Ok(mut map) = self.tokens.write() {
            map.remove(job_id);
        }
    }

    /// Signals cancellation to all active jobs matching source_id, or all jobs if None.
    pub fn cancel_source(&self, source_id: Option<&str>) {
        if let Ok(map) = self.tokens.read() {
            for (_, (sid, token)) in map.iter() {
                match (source_id, sid.as_deref()) {
                    (None, _) => token.store(true, Ordering::SeqCst),
                    (Some(target), Some(s)) if target == s => token.store(true, Ordering::SeqCst),
                    _ => {}
                }
            }
        }
    }

    /// Returns true if any active job for the given source is cancelled.
    pub fn is_source_cancelled(&self, source_id: Option<&str>) -> bool {
        if let Ok(map) = self.tokens.read() {
            for (_, (sid, token)) in map.iter() {
                match (source_id, sid.as_deref()) {
                    (None, _) if token.load(Ordering::SeqCst) => return true,
                    (Some(target), Some(s)) if target == s && token.load(Ordering::SeqCst) => {
                        return true
                    }
                    _ => {}
                }
            }
        }
        false
    }
}
