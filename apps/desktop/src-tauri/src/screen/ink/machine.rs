//! When the drawing layer is up, and when a picture is taken. No clock, no window, no capture: it
//! takes events and says what to do, so every rule here is a plain test.
//!
//! ```text
//!   key down -> Held --300ms--> Armed --drag--> Drawing --lift--> Settling --300ms--> Capturing
//!                 |               |   ^                            |                     |
//!              key up          key up  +------- another drag -------+              picture sent
//!                 v               v                                                       v
//!                Idle           Idle                                              Armed, or Idle
//! ```
//!
//! Drawing is optional: with no finished drag nothing is captured and nothing is sent. Releasing
//! the key with a drawing in hand takes the picture at once and holds the release back
//! (`Effect::Release`) until the picture has been sent, so the voice hears its question with it.

use super::stroke::{Ended, Ink, Point, Stroke};

/// How long the key is held before the layer appears, so a quick tap never covers the screen.
pub const HOLD_MS: u64 = 300;
/// How long after a drag is lifted another may still join it before the picture is taken.
pub const SETTLE_MS: u64 = 300;
/// The least time between two pictures. The service keeps one a second; this stays clear of it.
pub const MIN_CAPTURE_GAP_MS: u64 = 1_200;
/// An armed layer never outlives this, so a key release that never arrives cannot trap the mouse.
pub const WATCHDOG_MS: u64 = 90_000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Phase {
    #[default]
    Idle,
    Held,
    Armed,
    Drawing,
    Settling,
    Capturing,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Pen {
    Down(Point),
    Move(Point),
    Up,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Event {
    KeyDown,
    KeyUp,
    /// Escape, or anything else that ends the gesture without a picture.
    Cancel,
    /// The layer could not be shown: no live call, or no Screen Recording permission.
    Declined,
    Pen(Pen),
    /// A timer started by `Effect::Timer` elapsed.
    Timer(u64),
    Watchdog(u64),
    /// The picture of `epoch` was sent or failed.
    CaptureDone(u64),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Effect {
    Timer {
        id: u64,
        after_ms: u64,
    },
    Watchdog {
        id: u64,
        after_ms: u64,
    },
    Show,
    Hide,
    /// The lines changed: paint `Machine::strokes`.
    Repaint,
    Capture {
        epoch: u64,
        strokes: Vec<Stroke>,
    },
    /// The held-back key release may now be delivered.
    Release,
}

#[derive(Default)]
pub struct Machine {
    phase: Phase,
    ink: Ink,
    held: bool,
    release_when_done: bool,
    timer: u64,
    watchdog: u64,
    epoch: u64,
    last_capture_ms: Option<u64>,
}

impl Machine {
    pub fn phase(&self) -> Phase {
        self.phase
    }

    pub fn strokes(&self) -> &[Stroke] {
        self.ink.strokes()
    }

    /// Whether the picture of `epoch` is still wanted: a cancel makes every earlier one stale.
    pub fn is_current(&self, epoch: u64) -> bool {
        epoch == self.epoch
    }

    pub fn handle(&mut self, event: Event, now_ms: u64) -> Vec<Effect> {
        let mut out = Vec::new();
        match event {
            Event::KeyDown => self.key_down(&mut out),
            Event::KeyUp => self.key_up(now_ms, &mut out),
            Event::Cancel => self.cancel(&mut out),
            Event::Declined => {
                if matches!(self.phase, Phase::Held | Phase::Armed) {
                    self.phase = Phase::Idle;
                    self.timer += 1;
                    self.watchdog += 1;
                }
            }
            Event::Pen(pen) => self.pen(pen, &mut out),
            Event::Timer(id) if id == self.timer => self.timer_elapsed(now_ms, &mut out),
            Event::Watchdog(id) if id == self.watchdog && self.phase != Phase::Idle => {
                self.cancel(&mut out);
            }
            Event::CaptureDone(epoch) if epoch == self.epoch => self.capture_done(&mut out),
            Event::Timer(_) | Event::Watchdog(_) | Event::CaptureDone(_) => {}
        }
        out
    }

    fn start_timer(&mut self, after_ms: u64, out: &mut Vec<Effect>) {
        self.timer += 1;
        out.push(Effect::Timer {
            id: self.timer,
            after_ms,
        });
    }

    fn key_down(&mut self, out: &mut Vec<Effect>) {
        self.held = true;
        self.release_when_done = false; // the earlier release was delivered before this press
        self.epoch += 1;
        if self.phase == Phase::Idle {
            self.ink.clear();
            self.phase = Phase::Held;
            self.start_timer(HOLD_MS, out);
        } else if self.phase != Phase::Held {
            self.timer += 1;
            self.ink.clear();
            self.phase = Phase::Armed;
            self.watchdog += 1;
            out.extend([
                Effect::Repaint,
                Effect::Watchdog {
                    id: self.watchdog,
                    after_ms: WATCHDOG_MS,
                },
            ]);
        }
    }

    fn key_up(&mut self, now_ms: u64, out: &mut Vec<Effect>) {
        self.held = false;
        if self.phase == Phase::Drawing {
            self.ink.end();
            out.push(Effect::Repaint);
        }
        match self.phase {
            Phase::Drawing | Phase::Settling if self.ink.has_drawing() => {
                self.release_when_done = true;
                self.phase = Phase::Settling;
                self.capture(now_ms, out);
            }
            Phase::Capturing => self.release_when_done = true,
            Phase::Idle => out.push(Effect::Release),
            _ => self.stop(true, out),
        }
    }

    fn cancel(&mut self, out: &mut Vec<Effect>) {
        self.held = false;
        self.epoch += 1;
        self.stop(true, out);
    }

    /// Back to Idle: drop the lines and the layer, and optionally let the release through.
    fn stop(&mut self, release: bool, out: &mut Vec<Effect>) {
        let shown = self.phase != Phase::Idle && self.phase != Phase::Held;
        self.phase = Phase::Idle;
        self.timer += 1;
        self.watchdog += 1;
        self.release_when_done = false;
        self.ink.clear();
        if shown {
            out.push(Effect::Hide);
        }
        if release {
            out.push(Effect::Release);
        }
    }

    fn timer_elapsed(&mut self, now_ms: u64, out: &mut Vec<Effect>) {
        match self.phase {
            Phase::Held if self.held => {
                self.phase = Phase::Armed;
                self.watchdog += 1;
                out.push(Effect::Show);
                out.push(Effect::Watchdog {
                    id: self.watchdog,
                    after_ms: WATCHDOG_MS,
                });
            }
            Phase::Settling => self.capture(now_ms, out),
            _ => {}
        }
    }

    fn pen(&mut self, pen: Pen, out: &mut Vec<Effect>) {
        match (pen, self.phase) {
            (Pen::Down(at), Phase::Armed | Phase::Settling) if self.held => {
                self.timer += 1; // a second drag joins the first: the picture waits
                if self.ink.begin(at) {
                    self.phase = Phase::Drawing;
                } else if self.phase == Phase::Settling {
                    self.start_timer(SETTLE_MS, out); // nothing joined, so the picture is still due
                }
            }
            (Pen::Move(to), Phase::Drawing) => {
                if self.ink.extend(to) {
                    out.push(Effect::Repaint);
                }
            }
            (Pen::Up, Phase::Drawing) => {
                let ended = self.ink.end();
                if ended == Ended::Dropped {
                    out.push(Effect::Repaint);
                }
                if self.ink.has_drawing() {
                    self.phase = Phase::Settling;
                    self.start_timer(SETTLE_MS, out);
                } else {
                    self.phase = Phase::Armed;
                }
            }
            _ => {}
        }
    }

    /// Take the picture now, or wait out `MIN_CAPTURE_GAP_MS` so the service does not drop it.
    fn capture(&mut self, now_ms: u64, out: &mut Vec<Effect>) {
        if let Some(last) = self.last_capture_ms {
            let wait = (last + MIN_CAPTURE_GAP_MS).saturating_sub(now_ms);
            if wait > 0 {
                self.phase = Phase::Settling;
                self.start_timer(wait, out);
                return;
            }
        }
        self.epoch += 1;
        self.phase = Phase::Capturing;
        self.timer += 1;
        self.last_capture_ms = Some(now_ms);
        out.push(Effect::Capture {
            epoch: self.epoch,
            strokes: self.ink.strokes().to_vec(),
        });
    }

    fn capture_done(&mut self, out: &mut Vec<Effect>) {
        if self.phase != Phase::Capturing {
            return;
        }
        let release = self.release_when_done;
        self.ink.clear();
        out.push(Effect::Repaint);
        if self.held && !release {
            self.phase = Phase::Armed;
        } else {
            self.stop(release, out);
        }
    }
}

#[cfg(test)]
#[path = "machine_tests.rs"]
mod tests;
