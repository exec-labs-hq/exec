//! Virtual-clock regression tests for the loopback tick driver.

use crate::loopback_clock::{drive, LoopClock, MAX_CATCHUP_TICKS};
use std::time::Duration;

/// Virtual time; every sleep takes `overshoot` longer than requested.
struct Virtual {
    t: Duration,
    overshoot: Duration,
}

impl LoopClock for Virtual {
    fn now(&mut self) -> Duration {
        self.t
    }
    fn sleep(&mut self, d: Duration) {
        self.t += d + self.overshoot;
    }
}

#[test]
fn loopback_keeps_audio_clock_despite_timer_overshoot() {
    // 180 virtual seconds with 2 ms timer overshoot: 18000 ticks expected.
    let mut c = Virtual {
        t: Duration::ZERO,
        overshoot: Duration::from_millis(2),
    };
    let n = ticks_in_clocked(&mut c, Duration::from_secs(180));
    assert!((17_999..=18_001).contains(&n), "ticks={n}, want ~18000");
}

#[test]
fn loopback_long_stall_is_forgiven_not_burst() {
    let mut c = Virtual {
        t: Duration::ZERO,
        overshoot: Duration::ZERO,
    };
    let tick = Duration::from_millis(10);
    let n = std::cell::Cell::new(0u32);
    let mut burst = 0u32;
    let mut max_burst = 0u32;
    let mut stalled = false;
    let mut times = Vec::new();
    // Work stalls once for 10 s; count ticks that follow with no sleep.
    let cp = std::cell::RefCell::new(&mut c);
    drive(
        &mut Shared(&cp),
        tick,
        || n.get() < 500,
        || {
            n.set(n.get() + 1);
            let mut c = cp.borrow_mut();
            times.push(c.t);
            if n.get() == 100 && !stalled {
                stalled = true;
                c.t += Duration::from_secs(10);
            }
        },
    );
    for w in times.windows(2) {
        if w[1] - w[0] < tick {
            burst += 1;
            max_burst = max_burst.max(burst);
        } else {
            burst = 0;
        }
    }
    assert!(max_burst <= MAX_CATCHUP_TICKS, "burst={max_burst}");
}

struct Shared<'a, 'b>(&'a std::cell::RefCell<&'b mut Virtual>);

impl LoopClock for Shared<'_, '_> {
    fn now(&mut self) -> Duration {
        self.0.borrow().t
    }
    fn sleep(&mut self, d: Duration) {
        let mut c = self.0.borrow_mut();
        let o = c.overshoot;
        c.t += d + o;
    }
}

fn ticks_in_clocked(clock: &mut Virtual, total: Duration) -> u64 {
    let n = std::cell::Cell::new(0u64);
    let cell = std::cell::RefCell::new(clock);
    drive(
        &mut Shared(&cell),
        Duration::from_millis(10),
        || cell.borrow().t < total,
        || n.set(n.get() + 1),
    );
    n.get()
}
