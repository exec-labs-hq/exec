//! Bounded hot caches (feature spec "cache" in the local engine shape):
//! per-epoch prefetch candidates from stable voice query partials. Bounded by both
//! entry count per epoch and number of live epochs, so a runaway voice
//! session cannot grow this without limit — old epochs are evicted as new
//! ones arrive (barge-in naturally produces a new epoch).

use std::collections::VecDeque;

use crate::protocol::SearchHitWire;

const MAX_EPOCHS: usize = 8;
const MAX_CANDIDATES_PER_EPOCH: usize = 8;

pub struct PrefetchCache {
    // Ordered by insertion so eviction is FIFO across epochs.
    order: VecDeque<u64>,
    entries: std::collections::HashMap<u64, Vec<SearchHitWire>>,
}

impl PrefetchCache {
    pub fn new() -> Self {
        Self {
            order: VecDeque::new(),
            entries: std::collections::HashMap::new(),
        }
    }

    pub fn put(&mut self, epoch: u64, mut candidates: Vec<SearchHitWire>) {
        candidates.truncate(MAX_CANDIDATES_PER_EPOCH);
        if !self.entries.contains_key(&epoch) {
            self.order.push_back(epoch);
        }
        self.entries.insert(epoch, candidates);
        while self.order.len() > MAX_EPOCHS {
            if let Some(oldest) = self.order.pop_front() {
                self.entries.remove(&oldest);
            }
        }
    }

    pub fn take(&mut self, epoch: u64) -> Vec<SearchHitWire> {
        self.entries.remove(&epoch).unwrap_or_default()
    }
}

impl Default for PrefetchCache {
    fn default() -> Self {
        Self::new()
    }
}

/// Bounded hot query-result cache (feature spec "cache: bounded hot query/
/// index cache"). Keyed by an exact (query, filters-as-json, limit) string so
/// only byte-identical repeat searches hit — no fuzzy matching, no staleness
/// risk from near-misses. `invalidate_all()` is called on every write/forget
/// (see `main.rs`): correctness over cache-hit-rate, since a stale memory hit
/// is worse than a cache miss.
pub struct QueryCache {
    order: VecDeque<String>,
    entries: std::collections::HashMap<String, Vec<SearchHitWire>>,
    capacity: usize,
    pub hits: u64,
    pub misses: u64,
}

const DEFAULT_QUERY_CACHE_CAPACITY: usize = 64;

impl QueryCache {
    pub fn new() -> Self {
        Self::with_capacity(DEFAULT_QUERY_CACHE_CAPACITY)
    }

    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            order: VecDeque::new(),
            entries: std::collections::HashMap::new(),
            capacity,
            hits: 0,
            misses: 0,
        }
    }

    pub fn get(&mut self, key: &str) -> Option<Vec<SearchHitWire>> {
        match self.entries.get(key) {
            Some(v) => {
                self.hits += 1;
                Some(v.clone())
            }
            None => {
                self.misses += 1;
                None
            }
        }
    }

    pub fn put(&mut self, key: String, value: Vec<SearchHitWire>) {
        if !self.entries.contains_key(&key) {
            self.order.push_back(key.clone());
        }
        self.entries.insert(key, value);
        while self.order.len() > self.capacity {
            if let Some(oldest) = self.order.pop_front() {
                self.entries.remove(&oldest);
            }
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn invalidate_all(&mut self) {
        self.order.clear();
        self.entries.clear();
    }
}

impl Default for QueryCache {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{MemoryKind, MemoryScope, MemoryScopeKind, MemorySource, MemorySourceKind};
    use std::collections::HashMap;

    fn hit(id: &str) -> SearchHitWire {
        SearchHitWire {
            id: id.into(),
            kind: MemoryKind::Fact,
            text: "x".into(),
            summary: None,
            score: 1.0,
            source: MemorySource {
                kind: MemorySourceKind::User,
                id: None,
            },
            scope: MemoryScope {
                kind: MemoryScopeKind::User,
                user_id: "u1".into(),
                workspace_id: None,
                session_id: None,
            },
            entities: vec![],
            tags: vec![],
            refs: vec![],
            provenance: HashMap::new(),
        }
    }

    #[test]
    fn take_returns_and_clears_the_epoch() {
        let mut cache = PrefetchCache::new();
        cache.put(1, vec![hit("a")]);
        assert_eq!(cache.take(1).len(), 1);
        assert_eq!(cache.take(1).len(), 0);
    }

    #[test]
    fn old_epochs_are_evicted_beyond_bound() {
        let mut cache = PrefetchCache::new();
        for e in 0..(MAX_EPOCHS as u64 + 3) {
            cache.put(e, vec![hit("a")]);
        }
        assert_eq!(cache.take(0).len(), 0); // evicted
        assert_eq!(cache.take(MAX_EPOCHS as u64 + 2).len(), 1); // still present
    }

    #[test]
    fn query_cache_hits_on_exact_repeat_and_misses_otherwise() {
        let mut cache = QueryCache::new();
        assert_eq!(cache.get("q1"), None);
        cache.put("q1".to_string(), vec![hit("a")]);
        assert_eq!(cache.get("q1").unwrap().len(), 1);
        assert_eq!(cache.hits, 1);
        assert_eq!(cache.misses, 1);
    }

    #[test]
    fn query_cache_evicts_oldest_beyond_capacity() {
        let mut cache = QueryCache::with_capacity(2);
        cache.put("a".to_string(), vec![hit("1")]);
        cache.put("b".to_string(), vec![hit("2")]);
        cache.put("c".to_string(), vec![hit("3")]);
        assert_eq!(cache.len(), 2);
        assert_eq!(cache.get("a"), None); // evicted
        assert!(cache.get("c").is_some());
    }

    #[test]
    fn invalidate_all_clears_every_entry() {
        let mut cache = QueryCache::new();
        cache.put("a".to_string(), vec![hit("1")]);
        cache.invalidate_all();
        assert_eq!(cache.len(), 0);
        assert_eq!(cache.get("a"), None);
    }
}
