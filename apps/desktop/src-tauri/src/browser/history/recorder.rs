//! Records page loads into history without ever blocking the caller.
//!
//! Page loads are reported on the main thread. Each one is cleaned up and
//! handed to one writer thread over a small bounded queue. If the queue is full
//! (a stalled disk, or an agent loading pages faster than they can be saved)
//! the visit is dropped and counted, rather than growing memory or stalling
//! WebKit. The writer saves what is queued in batches, one transaction each.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::Arc;

use tauri::Url;

use super::queries::{self, Visit};
use crate::browser::profile::store::BrowserStore;

const QUEUE_CAPACITY: usize = 256;
const BATCH_LIMIT: usize = 64;
/// Prune expired rows once per this many saved visits (and once at start).
const PRUNE_EVERY: u64 = 500;
/// Addresses longer than this are not worth keeping (inline data, trackers).
const MAX_URL_BYTES: usize = 2048;
const MAX_TITLE_CHARS: usize = 300;

pub(crate) struct HistoryRecorder {
    sender: SyncSender<Visit>,
    dropped: Arc<AtomicU64>,
}

impl HistoryRecorder {
    /// Start the writer thread. `None` if the OS refuses a thread, in which
    /// case browsing works and history is simply not recorded.
    pub(crate) fn start(store: Arc<BrowserStore>) -> Option<Self> {
        let (sender, receiver) = sync_channel(QUEUE_CAPACITY);
        std::thread::Builder::new()
            .name("browser-history".to_owned())
            .spawn(move || run(&store, receiver))
            .map_err(|error| tracing::warn!(target: "browser", kind = ?error.kind(), "history is off; no writer thread"))
            .ok()?;
        Some(Self {
            sender,
            dropped: Arc::new(AtomicU64::new(0)),
        })
    }

    /// Queue one finished page load. Never blocks.
    pub(crate) fn record(&self, url: &str, title: &str) {
        let Some(visit) = clean_visit(url, title, now_ms()) else {
            return;
        };
        match self.sender.try_send(visit) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => {
                let dropped = self.dropped.fetch_add(1, Ordering::Relaxed) + 1;
                if dropped.is_power_of_two() {
                    tracing::warn!(target: "browser", dropped, "history is behind; visits skipped");
                }
            }
            Err(TrySendError::Disconnected(_)) => {}
        }
    }
}

fn run(store: &BrowserStore, receiver: Receiver<Visit>) {
    let _ = store.with(|connection| queries::prune(connection, now_ms()));
    let mut saved: u64 = 0;
    // Ends when the recorder (and so the sender) is dropped at shutdown.
    while let Ok(first) = receiver.recv() {
        let mut batch = vec![first];
        while batch.len() < BATCH_LIMIT {
            match receiver.try_recv() {
                Ok(visit) => batch.push(visit),
                Err(_) => break,
            }
        }
        let count = batch.len() as u64;
        let _ = store.with(|connection| queries::record_visits(connection, &batch));
        if (saved % PRUNE_EVERY) + count >= PRUNE_EVERY {
            let _ = store.with(|connection| queries::prune(connection, now_ms()));
        }
        saved += count;
    }
}

/// Keep only real web pages, without the in-page `#fragment`, with a bounded
/// address and title.
pub(crate) fn clean_visit(url: &str, title: &str, at_ms: i64) -> Option<Visit> {
    let mut parsed = Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    parsed.set_fragment(None);
    let url = String::from(parsed);
    if url.len() > MAX_URL_BYTES {
        return None;
    }
    let title: String = title.trim().chars().take(MAX_TITLE_CHARS).collect();
    Some(Visit { url, title, at_ms })
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_pages_are_kept_without_their_fragment() {
        let visit = clean_visit("https://a.com/page#section", "  Title  ", 1).unwrap();
        assert_eq!(visit.url, "https://a.com/page");
        assert_eq!(visit.title, "Title");

        assert!(clean_visit("about:blank", "", 1).is_none());
        assert!(clean_visit("file:///etc/passwd", "", 1).is_none());
        assert!(clean_visit("not a url", "", 1).is_none());
    }

    #[test]
    fn oversized_addresses_are_skipped_and_titles_truncated() {
        let long = format!("https://a.com/{}", "x".repeat(MAX_URL_BYTES));
        assert!(clean_visit(&long, "", 1).is_none());

        let title = "é".repeat(MAX_TITLE_CHARS + 50);
        let visit = clean_visit("https://a.com/", &title, 1).unwrap();
        assert_eq!(visit.title.chars().count(), MAX_TITLE_CHARS);
    }

    #[test]
    fn recorded_visits_reach_the_store() {
        let store = Arc::new(BrowserStore::in_memory());
        let recorder = HistoryRecorder::start(store.clone()).unwrap();

        recorder.record("https://a.com/", "A");
        drop(recorder);
        // The writer drains the queue before exiting; poll briefly for it.
        let mut rows = Vec::new();
        for _ in 0..100 {
            rows = store.with(|c| queries::list(c, "", None, 10)).unwrap();
            if !rows.is_empty() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].title, "A");
    }
}
