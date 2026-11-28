//! Child spool arrival wakes the uploader without an idle polling timer.

use std::path::Path;

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use super::{scheduler::WAKE, settings::Paths};

pub(super) struct SpoolWake {
    _watcher: RecommendedWatcher,
}

impl SpoolWake {
    pub(super) fn start(paths: &Paths) -> Option<Self> {
        match Self::watch(paths) {
            Ok(watcher) => {
                tracing::debug!(target: "metrics", "child metric spool watcher started");
                Some(watcher)
            }
            Err(error) => {
                tracing::warn!(target: "metrics", kind = ?error.kind,
                    "child metric spool watcher unavailable");
                None
            }
        }
    }

    fn watch(paths: &Paths) -> notify::Result<Self> {
        let base = paths.base().canonicalize()?;
        let spool = exec_runtime_metrics::spool_directory(&base);
        let watched_spool = spool.clone();
        let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
            // Notify coalesces bursts. No I/O, logging, or blocking in this OS callback.
            if exec_runtime_metrics::is_enabled()
                && event.is_ok_and(|event| is_spool_arrival(&event, &watched_spool))
            {
                WAKE.notify_one();
            }
        })?;
        // The base survives opt-out, while the spool directory is removed and recreated.
        watcher.watch(&base, RecursiveMode::Recursive)?;
        if std::fs::read_dir(&spool).is_ok_and(|mut entries| {
            entries.any(|entry| entry.is_ok_and(|entry| is_spool_file(&entry.path(), &spool)))
        }) {
            WAKE.notify_one();
        }
        Ok(Self { _watcher: watcher })
    }
}

impl Drop for SpoolWake {
    fn drop(&mut self) {
        tracing::debug!(target: "metrics", "child metric spool watcher stopped");
    }
}

fn is_spool_file(path: &Path, spool: &Path) -> bool {
    path.parent() == Some(spool) && path.extension().is_some_and(|ext| ext == "json")
}

fn is_spool_arrival(event: &Event, spool: &Path) -> bool {
    matches!(
        event.kind,
        EventKind::Any | EventKind::Create(_) | EventKind::Modify(_)
    ) && event.paths.iter().any(|path| is_spool_file(path, spool))
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, ModifyKind, RemoveKind};

    #[test]
    fn only_completed_child_spool_writes_schedule_uploads() {
        let spool = Path::new("/metrics/spool");
        for kind in [
            EventKind::Any,
            EventKind::Create(CreateKind::File),
            EventKind::Modify(ModifyKind::Any),
        ] {
            let event = Event::new(kind).add_path(spool.join("child.json"));
            assert!(is_spool_arrival(&event, spool));
        }
        for path in [
            "/metrics/pending.json",
            "/metrics/disabled",
            "/metrics/install_id",
            "/metrics/spool/child.tmp",
            "/metrics/spool/nested/child.json",
        ] {
            let event = Event::new(EventKind::Create(CreateKind::File)).add_path(path.into());
            assert!(!is_spool_arrival(&event, spool));
        }
        let removed =
            Event::new(EventKind::Remove(RemoveKind::File)).add_path(spool.join("child.json"));
        assert!(!is_spool_arrival(&removed, spool));
    }
}
