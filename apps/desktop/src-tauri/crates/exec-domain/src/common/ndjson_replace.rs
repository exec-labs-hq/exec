//! Retire queued intents under the writer's existing queue lock.
use super::*;

impl<K: Eq + Hash + Copy + Send + 'static> NdjsonWriter<K> {
    /// Cancel specific queued state changes and enqueue a priority stop atomically.
    /// Keep unrelated normal and priority work. Cancellation still removes stale
    /// starts if the stop cannot be admitted, without exceeding the reserved bound.
    pub fn priority_cancelling_coalesced<const N: usize>(
        &self,
        keys: [K; N],
        frame: OutboundFrame,
    ) -> WriteAcceptance {
        let (lock, wake) = &*self.queue;
        let mut queue = lock.lock().unwrap();
        for key in keys {
            queue.coalesced.remove(&key);
        }
        self.record_depth(queue.depth());
        if queue.closing || queue.closed || queue.priority.len() >= self.limits.priority_capacity {
            self.reject();
            return WriteAcceptance::Rejected;
        }
        queue.consecutive_priority = 0;
        queue.priority.push_back(frame);
        self.record_depth(queue.depth());
        wake.notify_one();
        WriteAcceptance::Accepted
    }

    /// Discard every pending lane and enqueue one bounded priority batch atomically.
    /// An OS write already in progress completes before this batch; producers cannot
    /// insert a frame between discarding stale intents and installing the batch.
    pub fn replace_pending_with_priority<const N: usize>(
        &self,
        frames: [OutboundFrame; N],
    ) -> WriteAcceptance {
        let (lock, wake) = &*self.queue;
        let mut queue = lock.lock().unwrap();
        if queue.closing || queue.closed || N == 0 || N > self.limits.priority_capacity {
            self.reject();
            return WriteAcceptance::Rejected;
        }
        queue.priority.clear();
        queue.normal.clear();
        queue.coalesced.clear();
        queue.consecutive_priority = 0;
        queue.priority.extend(frames);
        self.record_depth(queue.depth());
        wake.notify_one();
        WriteAcceptance::Accepted
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(label: &'static str) -> OutboundFrame {
        OutboundFrame {
            line: format!("{label}\n"),
            label,
        }
    }

    fn writer() -> NdjsonWriter<u8> {
        NdjsonWriter::detached(WriterLimits {
            normal_capacity: 4,
            priority_capacity: 2,
            log_tag: "replacement-test",
        })
    }

    #[test]
    fn replacement_discards_all_lanes_and_resets_fairness_for_the_whole_auth_pair() {
        let writer = writer();
        writer.priority(frame("old-cancel"));
        writer.normal(frame("old-bind"));
        writer.coalesced(1, frame("old-ptt"));
        writer.queue.0.lock().unwrap().consecutive_priority = MAX_CONSECUTIVE_PRIORITY;
        assert_eq!(
            writer.replace_pending_with_priority([frame("clear"), frame("new-auth")]),
            WriteAcceptance::Accepted
        );
        writer.normal(frame("new-bind"));
        let mut state = writer.queue.0.lock().unwrap();
        let labels: Vec<_> = std::iter::from_fn(|| state.pop_next())
            .map(|frame| frame.label)
            .collect();
        assert_eq!(labels, ["clear", "new-auth", "new-bind"]);
        assert_eq!(writer.health.lock().unwrap().queue_depth, 3);
    }

    #[test]
    fn an_invalid_or_closing_replacement_cannot_drop_already_admitted_frames() {
        let writer = writer();
        writer.normal(frame("keep"));
        assert_eq!(
            writer.replace_pending_with_priority([frame("one"), frame("two"), frame("three")]),
            WriteAcceptance::Rejected
        );
        assert_eq!(writer.queue_depth(), 1);
        writer.begin_close();
        assert_eq!(
            writer.replace_pending_with_priority([frame("clear")]),
            WriteAcceptance::Rejected
        );
        assert_eq!(
            writer.queue.0.lock().unwrap().pop_next().unwrap().label,
            "keep"
        );
    }

    #[test]
    fn cancellation_removes_only_named_state_and_preserves_priority_order_and_normal_work() {
        let writer = writer();
        writer.priority(frame("already-priority"));
        writer.normal(frame("keep-normal"));
        writer.coalesced(1, frame("old-start"));
        writer.coalesced(2, frame("other-state"));
        writer.queue.0.lock().unwrap().consecutive_priority = MAX_CONSECUTIVE_PRIORITY;
        assert_eq!(
            writer.priority_cancelling_coalesced([1], frame("stop")),
            WriteAcceptance::Accepted
        );
        let mut queue = writer.queue.0.lock().unwrap();
        let labels: Vec<_> = std::iter::from_fn(|| queue.pop_next())
            .map(|f| f.label)
            .collect();
        assert_eq!(
            labels,
            ["already-priority", "stop", "keep-normal", "other-state"]
        );
    }

    #[test]
    fn cancellation_cannot_overfill_priority_and_still_removes_the_stale_start() {
        let writer = writer();
        writer.priority(frame("first"));
        writer.priority(frame("second"));
        writer.normal(frame("keep-normal"));
        writer.coalesced(1, frame("old-start"));
        assert_eq!(
            writer.priority_cancelling_coalesced([1], frame("stop")),
            WriteAcceptance::Rejected
        );
        assert_eq!(writer.queue_depth(), 3);
        assert_eq!(writer.health.lock().unwrap().queue_depth, 3);
        assert!(!writer.queue.0.lock().unwrap().coalesced.contains_key(&1));
    }
}
