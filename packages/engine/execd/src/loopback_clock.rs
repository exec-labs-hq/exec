//! Tick driver for the hardware-free loopback "sound card".
//!
//! Plain English: the fake device must advance 16 kHz audio at wall-clock
//! speed. Sleeping a relative 10 ms after each block makes every tick last
//! 10 ms plus work plus timer overshoot, so the fake card runs slow. This
//! driver instead sleeps toward an absolute deadline `start + n * tick`.
//! Time, sleeping, and the per-tick work are injected so tests can drive it
//! with a virtual clock; `replay::spawn_loopback` runs this exact function.

use std::time::Duration;

/// Time source plus sleeper. Times are offsets from an arbitrary origin.
pub trait LoopClock {
    fn now(&mut self) -> Duration;
    fn sleep(&mut self, d: Duration);
}

/// Real clock backed by `Instant` and `thread::sleep`.
pub struct SystemClock(std::time::Instant);

impl SystemClock {
    pub fn new() -> Self {
        Self(std::time::Instant::now())
    }
}

impl LoopClock for SystemClock {
    fn now(&mut self) -> Duration {
        self.0.elapsed()
    }
    fn sleep(&mut self, d: Duration) {
        std::thread::sleep(d);
    }
}

/// Maximum ticks to recover back to back without sleeping.
/// Past this, the stall is forgiven (deadline rebased to now): a long
/// suspend or scheduler stall must not trigger an unbounded burst that
/// would overrun the input ring. 5 ticks = 50 ms of catch-up at most.
pub const MAX_CATCHUP_TICKS: u32 = 5;

/// Run `work` once per `tick` on an absolute timeline until `run` is false.
/// `run` is checked before every tick, so cancellation takes at most one
/// tick of sleep plus one tick of work.
pub fn drive<C: LoopClock>(
    clock: &mut C,
    tick: Duration,
    mut run: impl FnMut() -> bool,
    mut work: impl FnMut(),
) {
    let mut deadline = clock.now();
    while run() {
        work();
        deadline += tick;
        let now = clock.now();
        if now < deadline {
            clock.sleep(deadline - now);
        } else if now - deadline > tick * MAX_CATCHUP_TICKS {
            deadline = now; // stall too long to replay: forgive it
        }
    }
}
