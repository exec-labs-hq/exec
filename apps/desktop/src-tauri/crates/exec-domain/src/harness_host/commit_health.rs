//! Payload-free health tracking for the serialized transcript writer.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Instant;

const WINDOW_MS: u64 = 10_000;
const STALL_MS: u64 = 30_000;
const REQUIRED_WINDOWS: u8 = 3;
const TRANSACTION_BUDGET_MS: u64 = 5;
const MAX_WINDOW_SAMPLES: usize = 4_096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StorageHealth {
    Healthy,
    Degraded,
    Stalled,
}

#[derive(Debug)]
struct Tracker {
    window: u64,
    samples_ms: VecDeque<u64>,
    slow_windows: u8,
    healthy_windows: u8,
    degraded: bool,
    active_commits: u32,
    oldest_active_ms: Option<u64>,
    last_completed_ms: u64,
}

impl Tracker {
    fn new() -> Self {
        Self {
            window: 0,
            samples_ms: VecDeque::new(),
            slow_windows: 0,
            healthy_windows: 0,
            degraded: false,
            active_commits: 0,
            oldest_active_ms: None,
            last_completed_ms: 0,
        }
    }

    fn begin(&mut self, now_ms: u64) {
        self.advance(now_ms);
        self.active_commits = self.active_commits.saturating_add(1);
        if self.oldest_active_ms.is_none() {
            self.oldest_active_ms = Some(now_ms);
        }
    }

    fn complete(&mut self, started_ms: u64, now_ms: u64) {
        self.advance(now_ms);
        if self.samples_ms.len() == MAX_WINDOW_SAMPLES {
            self.samples_ms.pop_front();
        }
        self.samples_ms.push_back(now_ms.saturating_sub(started_ms));
        self.active_commits = self.active_commits.saturating_sub(1);
        if self.active_commits == 0 {
            self.oldest_active_ms = None;
        }
        self.last_completed_ms = now_ms;
    }

    fn health(&mut self, now_ms: u64) -> StorageHealth {
        self.advance(now_ms);
        if self
            .oldest_active_ms
            .is_some_and(|started| now_ms.saturating_sub(started) >= STALL_MS)
            && now_ms.saturating_sub(self.last_completed_ms) >= STALL_MS
        {
            StorageHealth::Stalled
        } else if self.degraded {
            StorageHealth::Degraded
        } else {
            StorageHealth::Healthy
        }
    }

    fn advance(&mut self, now_ms: u64) {
        let target = now_ms / WINDOW_MS;
        while self.window < target {
            self.finish_window();
            self.window += 1;
        }
    }

    fn finish_window(&mut self) {
        if self.samples_ms.is_empty() {
            return;
        }
        let mut samples: Vec<_> = self.samples_ms.drain(..).collect();
        samples.sort_unstable();
        let index = ((samples.len() * 95).saturating_sub(1)) / 100;
        if samples[index] > TRANSACTION_BUDGET_MS {
            self.slow_windows = self.slow_windows.saturating_add(1);
            self.healthy_windows = 0;
            if self.slow_windows >= REQUIRED_WINDOWS {
                self.degraded = true;
            }
        } else {
            self.healthy_windows = self.healthy_windows.saturating_add(1);
            self.slow_windows = 0;
            if self.healthy_windows >= REQUIRED_WINDOWS {
                self.degraded = false;
            }
        }
    }
}

#[derive(Debug)]
pub struct CommitHealthMonitor {
    epoch: Instant,
    tracker: Mutex<Tracker>,
}

impl CommitHealthMonitor {
    pub fn new() -> Self {
        Self {
            epoch: Instant::now(),
            tracker: Mutex::new(Tracker::new()),
        }
    }

    pub fn begin(&self) -> CommitGuard<'_> {
        let started_ms = self.now_ms();
        self.tracker.lock().unwrap().begin(started_ms);
        CommitGuard {
            monitor: self,
            started_ms,
            completed: false,
        }
    }

    pub fn health(&self) -> StorageHealth {
        self.tracker.lock().unwrap().health(self.now_ms())
    }

    fn now_ms(&self) -> u64 {
        self.epoch
            .elapsed()
            .as_millis()
            .try_into()
            .unwrap_or(u64::MAX)
    }
}

impl Default for CommitHealthMonitor {
    fn default() -> Self {
        Self::new()
    }
}

pub struct CommitGuard<'a> {
    monitor: &'a CommitHealthMonitor,
    started_ms: u64,
    completed: bool,
}

impl CommitGuard<'_> {
    pub fn complete(mut self) {
        self.monitor
            .tracker
            .lock()
            .unwrap()
            .complete(self.started_ms, self.monitor.now_ms());
        self.completed = true;
    }
}

impl Drop for CommitGuard<'_> {
    fn drop(&mut self) {
        if !self.completed {
            self.monitor
                .tracker
                .lock()
                .unwrap()
                .complete(self.started_ms, self.monitor.now_ms());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record_window(tracker: &mut Tracker, window: u64, latency_ms: u64) {
        let started = window * WINDOW_MS + 1;
        tracker.begin(started);
        tracker.complete(started, started + latency_ms);
        tracker.health((window + 1) * WINDOW_MS);
    }

    #[test]
    fn three_slow_windows_degrade_and_three_healthy_windows_recover() {
        let mut tracker = Tracker::new();
        for window in 0..3 {
            record_window(&mut tracker, window, 6);
        }
        assert_eq!(tracker.health(30_001), StorageHealth::Degraded);
        for window in 3..6 {
            record_window(&mut tracker, window, 1);
        }
        assert_eq!(tracker.health(60_001), StorageHealth::Healthy);
    }

    #[test]
    fn one_slow_window_does_not_flap_global_state() {
        let mut tracker = Tracker::new();
        record_window(&mut tracker, 0, 100);
        assert_eq!(tracker.health(WINDOW_MS + 1), StorageHealth::Healthy);
    }

    #[test]
    fn thirty_seconds_without_an_active_commit_completion_stalls_new_work() {
        let mut tracker = Tracker::new();
        tracker.begin(1);
        assert_eq!(tracker.health(STALL_MS), StorageHealth::Healthy);
        assert_eq!(tracker.health(STALL_MS + 1), StorageHealth::Stalled);
    }
}
