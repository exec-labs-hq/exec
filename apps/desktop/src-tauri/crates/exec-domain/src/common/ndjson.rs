//! Bounded, watchdogged NDJSON writer for a supervised child process.
//!
//! Shared by Voice Input Host and Harness Host so both supervised child-process
//! seams share one implementation of the concurrency
//! rules below. Copying three hundred lines of lock and condvar discipline into a
//! second bridge would guarantee the two eventually diverge, and the divergence
//! would show up as a wedged pipe on a user's machine rather than in a test.
//!
//! The rules this type exists to enforce:
//!
//! 1. **A caller never blocks on OS I/O.** Only the writer thread owns the pipe.
//!    Callers hold the queue lock for microseconds and hand over a formatted line.
//! 2. **Every lane is bounded.** A busy agent fills the normal lane; it must not
//!    be able to starve interrupt, approval, or shutdown traffic, so the priority
//!    lane has reserved capacity of its own.
//! 3. **A full queue rejects instead of growing.** An unbounded queue converts a
//!    stuck child into unbounded memory growth.
//! 4. **A stall is observable from outside.** A blocked `write_all` cannot be
//!    interrupted, so an independent watchdog has to be able to see that no flush
//!    has made progress and escalate to killing the process tree.
//! 5. **A coalescing lane exists for latest-value-wins state.** Repeated "current
//!    selection" frames must not accumulate behind a slow pipe.

use std::collections::{HashMap, VecDeque};
use std::hash::Hash;
use std::io::Write;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

#[path = "ndjson_replace.rs"]
mod replacement;

/// What happened to a frame a caller handed over.
///
/// `Rejected` is a real outcome the caller must handle, not an error to unwrap:
/// during shutdown, or behind a wedged pipe, refusing work is correct.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WriteAcceptance {
    Accepted,
    /// Replaced an equivalent frame still waiting in the coalescing lane.
    Coalesced,
    Rejected,
}

/// One formatted line plus a label safe to log.
///
/// The label never contains user text, credentials, or a command line: writer
/// diagnostics are read from logs, and logs must stay safe to share.
#[derive(Debug, Clone)]
pub struct OutboundFrame {
    pub line: String,
    pub label: &'static str,
}

#[derive(Debug)]
struct WriterState<K: Eq + Hash + Copy> {
    priority: VecDeque<OutboundFrame>,
    normal: VecDeque<OutboundFrame>,
    coalesced: HashMap<K, OutboundFrame>,
    consecutive_priority: usize,
    closing: bool,
    closed: bool,
}

/// Preserve low latency for control traffic without starving an older normal
/// request forever under sustained priority traffic.
const MAX_CONSECUTIVE_PRIORITY: usize = 8;

impl<K: Eq + Hash + Copy> Default for WriterState<K> {
    fn default() -> Self {
        Self {
            priority: VecDeque::new(),
            normal: VecDeque::new(),
            coalesced: HashMap::new(),
            consecutive_priority: 0,
            closing: false,
            closed: false,
        }
    }
}

impl<K: Eq + Hash + Copy> WriterState<K> {
    fn depth(&self) -> usize {
        self.priority.len() + self.normal.len() + self.coalesced.len()
    }

    fn is_empty(&self) -> bool {
        self.priority.is_empty() && self.normal.is_empty() && self.coalesced.is_empty()
    }

    /// Priority first, with a bounded burst so ordinary traffic makes progress.
    fn pop_next(&mut self) -> Option<OutboundFrame> {
        if !self.priority.is_empty()
            && (self.normal.is_empty() || self.consecutive_priority < MAX_CONSECUTIVE_PRIORITY)
        {
            self.consecutive_priority = self.consecutive_priority.saturating_add(1);
            return self.priority.pop_front();
        }
        if let Some(frame) = self.normal.pop_front() {
            self.consecutive_priority = 0;
            return Some(frame);
        }
        if let Some(frame) = self.priority.pop_front() {
            self.consecutive_priority = self.consecutive_priority.saturating_add(1);
            return Some(frame);
        }
        self.consecutive_priority = 0;
        self.coalesced
            .keys()
            .next()
            .copied()
            .and_then(|key| self.coalesced.remove(&key))
    }

    fn drain_and_close(&mut self) {
        self.priority.clear();
        self.normal.clear();
        self.coalesced.clear();
        self.closing = true;
        self.closed = true;
    }
}

/// Observable writer state for the watchdog and health reporting.
#[derive(Debug)]
pub struct WriterHealth {
    pub last_flush: Instant,
    /// Set while an OS write is in flight. A value older than the stall timeout
    /// means the pipe is wedged, which no amount of waiting will fix.
    pub write_started: Option<Instant>,
    pub rejected: u64,
    pub queue_depth: usize,
    pub max_queue_depth: usize,
    pub unhealthy: bool,
    pub watchdog_fired: bool,
}

impl Default for WriterHealth {
    fn default() -> Self {
        Self {
            last_flush: Instant::now(),
            write_started: None,
            rejected: 0,
            queue_depth: 0,
            max_queue_depth: 0,
            unhealthy: false,
            watchdog_fired: false,
        }
    }
}

/// Per-seam knobs. Named so a call site reads as intent, not as two integers.
#[derive(Debug, Clone, Copy)]
pub struct WriterLimits {
    pub normal_capacity: usize,
    pub priority_capacity: usize,
    /// Prefix for writer diagnostics, for example `voice-input` or `harness-host`.
    pub log_tag: &'static str,
}

/// Bounded, non-blocking producer side of a child process's stdin.
///
/// `K` is the coalescing key type, so each seam declares its own latest-value
/// lanes without this module knowing anything about either protocol.
pub struct NdjsonWriter<K: Eq + Hash + Copy + Send + 'static> {
    queue: Arc<(Mutex<WriterState<K>>, Condvar)>,
    health: Arc<Mutex<WriterHealth>>,
    limits: WriterLimits,
}

impl<K: Eq + Hash + Copy + Send + 'static> NdjsonWriter<K> {
    /// Start the single writer thread that owns `sink`.
    pub fn spawn<W: Write + Send + 'static>(sink: W, limits: WriterLimits) -> Arc<Self> {
        let writer = Arc::new(Self {
            queue: Arc::new((Mutex::new(WriterState::default()), Condvar::new())),
            health: Arc::new(Mutex::new(WriterHealth::default())),
            limits,
        });
        let queue = writer.queue.clone();
        let health = writer.health.clone();
        let log_tag = limits.log_tag;
        std::thread::Builder::new()
            .name(format!("{log_tag}-stdin-writer"))
            .spawn(move || writer_main(sink, &queue, &health, log_tag))
            .expect("ndjson writer thread starts");
        writer
    }

    /// A queue with no thread behind it, for tests that assert admission policy
    /// without needing a pipe.
    #[cfg(test)]
    pub fn detached(limits: WriterLimits) -> Self {
        Self {
            queue: Arc::new((Mutex::new(WriterState::default()), Condvar::new())),
            health: Arc::new(Mutex::new(WriterHealth::default())),
            limits,
        }
    }

    /// Enqueue on the reserved lane. Used only for shutdown, cancellation, and
    /// answering something the harness is blocked on.
    pub fn priority(&self, frame: OutboundFrame) -> WriteAcceptance {
        let (lock, wake) = &*self.queue;
        let mut queue = lock.lock().unwrap();
        if queue.closing || queue.closed || queue.priority.len() >= self.limits.priority_capacity {
            self.reject();
            return WriteAcceptance::Rejected;
        }
        queue.priority.push_back(frame);
        self.record_depth(queue.depth());
        wake.notify_one();
        WriteAcceptance::Accepted
    }

    pub fn normal(&self, frame: OutboundFrame) -> WriteAcceptance {
        let (lock, wake) = &*self.queue;
        let mut queue = lock.lock().unwrap();
        if queue.closing || queue.closed || queue.normal.len() >= self.limits.normal_capacity {
            self.reject();
            return WriteAcceptance::Rejected;
        }
        queue.normal.push_back(frame);
        self.record_depth(queue.depth());
        let depth = queue.normal.len();
        wake.notify_one();
        drop(queue);
        // Log at a few thresholds rather than every frame: a backlog is worth
        // knowing about, a log line per frame is its own outage.
        if depth == self.limits.normal_capacity / 2 || depth == self.limits.normal_capacity {
            eprintln!(
                "[{}] normal writer queue at {depth}/{}",
                self.limits.log_tag, self.limits.normal_capacity
            );
        }
        WriteAcceptance::Accepted
    }

    /// Enqueue latest-value-wins state. Never rejects for capacity, because the
    /// lane holds at most one frame per key.
    pub fn coalesced(&self, key: K, frame: OutboundFrame) -> WriteAcceptance {
        let (lock, wake) = &*self.queue;
        let mut queue = lock.lock().unwrap();
        if queue.closing || queue.closed {
            self.reject();
            return WriteAcceptance::Rejected;
        }
        let replaced = queue.coalesced.insert(key, frame).is_some();
        self.record_depth(queue.depth());
        wake.notify_one();
        if replaced {
            WriteAcceptance::Coalesced
        } else {
            WriteAcceptance::Accepted
        }
    }

    fn record_depth(&self, depth: usize) {
        let mut health = self.health.lock().unwrap();
        health.queue_depth = depth;
        health.max_queue_depth = health.max_queue_depth.max(depth);
    }

    fn reject(&self) {
        let mut health = self.health.lock().unwrap();
        health.rejected = health.rejected.saturating_add(1);
        health.unhealthy = true;
    }

    /// Stop accepting new frames and let the writer thread drain what is queued.
    pub fn begin_close(&self) {
        let (lock, wake) = &*self.queue;
        lock.lock().unwrap().closing = true;
        wake.notify_one();
    }

    /// Wait for the writer thread to finish draining, bounded by `timeout`.
    pub fn wait_closed(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let (lock, wake) = &*self.queue;
        let mut queue = lock.lock().unwrap();
        while !queue.closed {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return false;
            }
            let (next, result) = wake.wait_timeout(queue, remaining).unwrap();
            queue = next;
            if result.timed_out() && !queue.closed {
                return false;
            }
        }
        true
    }

    /// Whether the pipe has stopped making progress.
    ///
    /// Two independent symptoms, because they fail differently: an OS write that
    /// never returns, and a queue that never drains.
    pub fn stalled(&self, now: Instant, timeout: Duration) -> bool {
        let health = self.health.lock().unwrap();
        if health
            .write_started
            .is_some_and(|at| now.duration_since(at) >= timeout)
        {
            return true;
        }
        let last_flush = health.last_flush;
        drop(health);
        let queue = self.queue.0.lock().unwrap();
        !queue.is_empty() && now.duration_since(last_flush) >= timeout
    }

    /// True when a write has failed, a frame was rejected, or the watchdog fired.
    pub fn is_unhealthy(&self) -> bool {
        self.health.lock().unwrap().unhealthy
    }

    /// Mark the seam unhealthy without claiming the watchdog.
    pub fn mark_unhealthy(&self) {
        self.health.lock().unwrap().unhealthy = true;
    }

    /// Total frames waiting across all lanes. Read by tests and by the Harness
    /// Host bridge's health surface (T3).
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn queue_depth(&self) -> usize {
        self.queue.0.lock().unwrap().depth()
    }

    /// How many frames were refused. A non-zero count means the UI was told
    /// "rejected" at least once and should not claim the seam is healthy.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn rejected_count(&self) -> u64 {
        self.health.lock().unwrap().rejected
    }

    /// Claim the right to escalate a stall, returning false if another observer
    /// already did.
    ///
    /// Escalation kills the process tree, so exactly one caller may win. Doing
    /// this as one guarded operation removes the "lock, check, set, unlock"
    /// dance from every call site, which is where that race would hide.
    pub fn claim_watchdog(&self) -> bool {
        let mut health = self.health.lock().unwrap();
        if health.watchdog_fired {
            return false;
        }
        health.watchdog_fired = true;
        health.unhealthy = true;
        true
    }
}

fn writer_main<W: Write, K: Eq + Hash + Copy>(
    mut sink: W,
    queue: &Arc<(Mutex<WriterState<K>>, Condvar)>,
    health: &Arc<Mutex<WriterHealth>>,
    log_tag: &'static str,
) {
    loop {
        let (frame, queue_depth) = {
            let (lock, wake) = &**queue;
            let mut state = lock.lock().unwrap();
            while state.is_empty() && !state.closing {
                state = wake.wait(state).unwrap();
            }
            let frame = state.pop_next();
            if frame.is_none() && state.closing {
                state.closed = true;
                wake.notify_all();
                return;
            }
            let depth = state.depth();
            (frame, depth)
        };
        let Some(frame) = frame else { continue };
        {
            let mut status = health.lock().unwrap();
            status.queue_depth = queue_depth;
            status.write_started = Some(Instant::now());
        }
        let result = sink
            .write_all(frame.line.as_bytes())
            .and_then(|()| sink.flush());
        let mut status = health.lock().unwrap();
        status.write_started = None;
        if let Err(error) = result {
            // The pipe is gone. Draining the queue is the honest response:
            // pretending later frames were delivered would be worse than
            // rejecting them, and the supervisor restarts the child.
            status.unhealthy = true;
            eprintln!(
                "[{log_tag}] writer failed ({error}); dropping {}",
                frame.label
            );
            drop(status);
            let (lock, wake) = &**queue;
            lock.lock().unwrap().drain_and_close();
            wake.notify_all();
            return;
        }
        status.last_flush = Instant::now();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
    enum TestKey {
        Selection,
        Other,
    }

    fn limits() -> WriterLimits {
        WriterLimits {
            normal_capacity: 4,
            priority_capacity: 2,
            log_tag: "test",
        }
    }

    fn frame(label: &'static str) -> OutboundFrame {
        OutboundFrame {
            line: format!("{{\"t\":\"{label}\"}}\n"),
            label,
        }
    }

    /// The whole point of two lanes: a flood of ordinary traffic must never make
    /// cancellation or shutdown undeliverable.
    #[test]
    fn normal_saturation_never_consumes_reserved_priority_capacity() {
        let writer = NdjsonWriter::<TestKey>::detached(limits());

        for _ in 0..limits().normal_capacity {
            assert_eq!(writer.normal(frame("send")), WriteAcceptance::Accepted);
        }
        assert_eq!(
            writer.normal(frame("send")),
            WriteAcceptance::Rejected,
            "the normal lane must be bounded"
        );

        assert_eq!(
            writer.priority(frame("interrupt")),
            WriteAcceptance::Accepted,
            "priority capacity is reserved, not shared"
        );
    }

    #[test]
    fn the_priority_lane_is_bounded_too() {
        let writer = NdjsonWriter::<TestKey>::detached(limits());

        for _ in 0..limits().priority_capacity {
            assert_eq!(
                writer.priority(frame("interrupt")),
                WriteAcceptance::Accepted
            );
        }

        assert_eq!(
            writer.priority(frame("interrupt")),
            WriteAcceptance::Rejected,
            "an unbounded priority lane is still unbounded memory"
        );
        assert_eq!(writer.rejected_count(), 1);
    }

    #[test]
    fn coalesced_lane_retains_only_the_latest_state_per_key() {
        let writer = NdjsonWriter::<TestKey>::detached(limits());

        assert_eq!(
            writer.coalesced(TestKey::Selection, frame("model-a")),
            WriteAcceptance::Accepted
        );
        assert_eq!(
            writer.coalesced(TestKey::Selection, frame("model-b")),
            WriteAcceptance::Coalesced
        );
        assert_eq!(
            writer.coalesced(TestKey::Other, frame("other")),
            WriteAcceptance::Accepted
        );

        assert_eq!(
            writer.queue_depth(),
            2,
            "repeated state must not accumulate behind a slow pipe"
        );
    }

    #[test]
    fn a_closing_writer_refuses_every_lane() {
        let writer = NdjsonWriter::<TestKey>::detached(limits());
        writer.begin_close();

        assert_eq!(writer.normal(frame("send")), WriteAcceptance::Rejected);
        assert_eq!(
            writer.priority(frame("interrupt")),
            WriteAcceptance::Rejected
        );
        assert_eq!(
            writer.coalesced(TestKey::Selection, frame("model")),
            WriteAcceptance::Rejected
        );
    }

    /// A queue that stops draining must be visible without any caller blocking to
    /// find out.
    #[test]
    fn queued_writer_stall_is_detected_without_blocking_a_caller() {
        let writer = NdjsonWriter::<TestKey>::detached(limits());
        writer.normal(frame("send"));
        {
            let mut health = writer.health.lock().unwrap();
            health.last_flush = Instant::now() - Duration::from_secs(30);
        }

        assert!(writer.stalled(Instant::now(), Duration::from_secs(5)));
    }

    #[test]
    fn an_empty_queue_is_never_reported_as_stalled() {
        let writer = NdjsonWriter::<TestKey>::detached(limits());
        {
            let mut health = writer.health.lock().unwrap();
            health.last_flush = Instant::now() - Duration::from_secs(30);
        }

        assert!(
            !writer.stalled(Instant::now(), Duration::from_secs(5)),
            "an idle seam is healthy, not stalled"
        );
    }

    struct BlockingSink {
        gate: Arc<Mutex<bool>>,
    }

    impl Write for BlockingSink {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            // Model a pipe whose peer stopped reading: the write never returns
            // until something outside unblocks it.
            loop {
                if *self.gate.lock().unwrap() {
                    return Ok(bytes.len());
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// An OS write cannot be cancelled, so the only way out is for an independent
    /// observer to notice and escalate. This is the regression test for a bridge
    /// that hangs app quit behind a wedged pipe.
    #[test]
    fn blocked_os_write_is_visible_to_independent_watchdog() {
        let gate = Arc::new(Mutex::new(false));
        let writer = NdjsonWriter::<TestKey>::spawn(
            BlockingSink { gate: gate.clone() },
            WriterLimits {
                normal_capacity: 4,
                priority_capacity: 2,
                log_tag: "test",
            },
        );
        writer.normal(frame("send"));

        // Wait for the writer thread to actually enter the blocked write.
        let deadline = Instant::now() + Duration::from_secs(2);
        while writer.health.lock().unwrap().write_started.is_none() {
            assert!(Instant::now() < deadline, "writer never started the write");
            std::thread::sleep(Duration::from_millis(5));
        }
        let started = writer.health.lock().unwrap().write_started.unwrap();

        assert!(
            writer.stalled(started + Duration::from_secs(10), Duration::from_secs(5)),
            "a blocked write must be observable from outside the writer thread"
        );

        *gate.lock().unwrap() = true;
        writer.begin_close();
        assert!(writer.wait_closed(Duration::from_secs(2)));
    }

    /// A pipe that fails must not leave callers believing later frames were sent.
    #[test]
    fn a_failed_write_closes_the_queue_so_later_frames_are_refused() {
        struct FailingSink;
        impl Write for FailingSink {
            fn write(&mut self, _bytes: &[u8]) -> std::io::Result<usize> {
                Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "gone"))
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }

        let writer = NdjsonWriter::<TestKey>::spawn(FailingSink, limits());
        writer.normal(frame("send"));

        let deadline = Instant::now() + Duration::from_secs(2);
        while writer.normal(frame("send")) != WriteAcceptance::Rejected {
            assert!(
                Instant::now() < deadline,
                "a broken pipe must close the queue"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// Escalation kills a process tree, so exactly one observer may win the race.
    #[test]
    fn only_one_observer_can_claim_the_stall_watchdog() {
        let writer = NdjsonWriter::<TestKey>::detached(limits());

        assert!(writer.claim_watchdog());
        assert!(!writer.claim_watchdog());
        assert!(writer.is_unhealthy());
    }

    #[test]
    fn frames_leave_in_priority_then_normal_then_coalesced_order() {
        let mut state = WriterState::<TestKey>::default();
        state.normal.push_back(frame("send"));
        state.coalesced.insert(TestKey::Selection, frame("model"));
        state.priority.push_back(frame("interrupt"));

        let order: Vec<&str> = std::iter::from_fn(|| state.pop_next())
            .map(|frame| frame.label)
            .collect();

        assert_eq!(order, vec!["interrupt", "send", "model"]);
    }

    #[test]
    fn sustained_priority_traffic_cannot_starve_an_older_normal_frame() {
        let mut state = WriterState::<TestKey>::default();
        state.normal.push_back(frame("send"));
        for _ in 0..(MAX_CONSECUTIVE_PRIORITY + 2) {
            state.priority.push_back(frame("interrupt"));
        }

        let labels: Vec<&str> = std::iter::from_fn(|| state.pop_next())
            .take(MAX_CONSECUTIVE_PRIORITY + 1)
            .map(|frame| frame.label)
            .collect();

        assert_eq!(labels.last(), Some(&"send"));
    }
}
