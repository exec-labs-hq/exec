//! Double-tap recognizer for the hands-free voice gesture.
//!
//! Plain English: the chosen modifier pair is pressed and released twice, quickly. Each press
//! must be short, and the second press must start soon after the first one ended. The recognizer
//! says "yes" exactly when the second short press is released. It never reads a clock; the
//! caller passes in a millisecond timestamp with every event, so it is fully deterministic.

/// Longest a press may last and still count as a tap.
const MAX_HOLD_MS: u64 = 200;
/// Longest pause between releasing the first tap and pressing for the second.
const MAX_GAP_MS: u64 = 350;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum Phase {
    /// Nothing in progress.
    #[default]
    Idle,
    /// First press is held, started at this time.
    FirstDown(u64),
    /// First tap finished at this time; waiting for the second press.
    Gap(u64),
    /// Second press is held, started at this time.
    SecondDown(u64),
}

/// Tracks down/up events of the modifier pair and detects two quick taps.
#[derive(Debug, Default)]
pub(crate) struct DoubleTap {
    phase: Phase,
    /// Newest timestamp seen, used to reject time going backwards.
    last_ms: u64,
}

impl DoubleTap {
    /// The pair went down. A repeat while already held is ignored, not restarted.
    pub(crate) fn down(&mut self, now_ms: u64) {
        let stale = self.is_stale(now_ms);
        if stale {
            self.phase = Phase::Idle;
        }
        self.last_ms = now_ms;
        self.phase = match self.phase {
            Phase::Idle => Phase::FirstDown(now_ms),
            Phase::Gap(released) if now_ms - released <= MAX_GAP_MS => Phase::SecondDown(now_ms),
            // Gap too long: this press is a fresh first tap.
            Phase::Gap(_) => Phase::FirstDown(now_ms),
            held @ (Phase::FirstDown(_) | Phase::SecondDown(_)) => held,
        };
    }

    /// The pair was released. Returns true only when this completes the second short tap.
    pub(crate) fn up(&mut self, now_ms: u64) -> bool {
        if self.is_stale(now_ms) {
            // Time went backwards: the old tap can no longer be trusted.
            self.reset();
            return false;
        }
        self.last_ms = now_ms;
        match self.phase {
            Phase::FirstDown(start) => {
                self.phase = if now_ms - start <= MAX_HOLD_MS {
                    Phase::Gap(now_ms)
                } else {
                    Phase::Idle
                };
                false
            }
            Phase::SecondDown(start) => {
                self.phase = Phase::Idle;
                now_ms - start <= MAX_HOLD_MS
            }
            // A release with no matching press changes nothing.
            Phase::Idle | Phase::Gap(_) => false,
        }
    }

    /// Forget any partial tap (Escape, focus loss, or the gesture being cancelled).
    pub(crate) fn reset(&mut self) {
        self.phase = Phase::Idle;
        self.last_ms = 0;
    }

    fn is_stale(&self, now_ms: u64) -> bool {
        now_ms < self.last_ms
    }
}

#[cfg(test)]
#[path = "taps_tests.rs"]
mod tests;
