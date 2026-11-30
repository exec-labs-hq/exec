//! The dictation take as a pure state machine: events in, effects out.
//!
//! Why: a take crosses a key, a timer, a child process, a paste and an overlay, and the rules for
//! how they interleave (a release racing the start threshold, a late result after Escape, the
//! time cap) must be decided in one place that touches no OS. Everything with a side effect is
//! returned as an [`Effect`] for `runner.rs` to carry out, strictly in order.
//! How it fits: `runner` feeds [`Event`]s from the hotkey worker, timers, the voice host and the
//! overlay buttons, and executes what comes back.

pub use super::model::*;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(super) enum Phase {
    #[default]
    Idle,
    Arming(String),
    Listening(String),
    Transcribing(String),
    Delivering {
        take: String,
        text: String,
    },
    Inserted,
    Kept(String),
    Failed {
        /// `None` keeps the failure visible after its retry audio has been released.
        retry: Option<String>,
        pending: Option<String>,
    },
}

#[derive(Debug, Default)]
pub struct Machine {
    pub(super) phase: Phase,
    /// Changes with every phase, so a timer armed in an earlier phase can never act in a later one.
    pub(super) epoch: u64,
}

impl Machine {
    /// The phase counter timers are matched against.
    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    pub fn can_copy(&self) -> bool {
        matches!(self.phase, Phase::Kept(_))
    }

    pub fn is_delivering(&self) -> bool {
        matches!(self.phase, Phase::Delivering { .. })
    }

    #[cfg(test)]
    pub fn is_idle(&self) -> bool {
        self.phase == Phase::Idle
    }

    pub fn handle(&mut self, event: Event) -> Vec<Effect> {
        let phase = std::mem::take(&mut self.phase);
        let mut out = Vec::new();
        self.phase = match (phase, event) {
            (phase, Event::Timer { timer, epoch }) if epoch == self.epoch => {
                self.on_timer(phase, timer, &mut out)
            }
            (phase, Event::Timer { .. }) => phase,
            (phase, Event::KeyDown { take, allowed }) => {
                self.on_key_down(phase, take, allowed, &mut out)
            }
            (phase, Event::KeyUp) => self.on_key_up(phase, &mut out),
            (phase, Event::Abort) => self.on_abort(phase, &mut out),
            (phase, Event::Escape) => self.on_cancel(phase, &mut out),
            (phase, Event::Result { take, text }) => self.on_result(phase, take, text, &mut out),
            (phase, Event::Failed { take, reason }) => {
                self.on_failed(phase, take, reason, &mut out)
            }
            (phase, Event::Delivered { take, outcome }) => {
                self.on_delivered(phase, take, outcome, &mut out)
            }
            (phase, Event::Action(action)) => self.on_action(phase, action, &mut out),
        };
        out
    }

    /// Enter a phase: bump the epoch so older timers are dead, then arm this phase's timers.
    pub(super) fn enter(
        &mut self,
        phase: Phase,
        timers: &[(Timer, u64)],
        out: &mut Vec<Effect>,
    ) -> Phase {
        self.epoch += 1;
        for &(timer, ms) in timers {
            out.push(Effect::Arm {
                timer,
                ms,
                epoch: self.epoch,
            });
        }
        phase
    }

    fn on_key_down(
        &mut self,
        phase: Phase,
        take: String,
        allowed: bool,
        out: &mut Vec<Effect>,
    ) -> Phase {
        match phase {
            // One take at a time: a press during a take, a paste or a pending start is not a new one.
            busy @ (Phase::Arming(_)
            | Phase::Listening(_)
            | Phase::Transcribing(_)
            | Phase::Delivering { .. }) => busy,
            _ if !allowed => phase,
            Phase::Failed {
                retry,
                pending: None,
            } => {
                out.push(Effect::Arm {
                    timer: Timer::Threshold,
                    ms: THRESHOLD_MS,
                    epoch: self.epoch,
                });
                Phase::Failed {
                    retry,
                    pending: Some(take),
                }
            }
            Phase::Failed { .. } => phase,
            previous => {
                if matches!(previous, Phase::Kept(_) | Phase::Inserted) {
                    out.push(Effect::Hide);
                }
                self.enter(
                    Phase::Arming(take),
                    &[(Timer::Threshold, THRESHOLD_MS)],
                    out,
                )
            }
        }
    }

    fn on_key_up(&mut self, phase: Phase, out: &mut Vec<Effect>) -> Phase {
        match phase {
            Phase::Failed {
                retry,
                pending: Some(_),
            } => {
                out.push(Effect::Disarm(Timer::Threshold));
                Phase::Failed {
                    retry,
                    pending: None,
                }
            }
            Phase::Arming(_) => {
                out.push(Effect::Hide);
                self.enter(Phase::Idle, &[], out)
            }
            Phase::Listening(take) => self.finish_listening(take, EndReason::Released, out),
            other => other,
        }
    }

    fn on_abort(&mut self, phase: Phase, out: &mut Vec<Effect>) -> Phase {
        match phase {
            Phase::Failed { .. } => self.on_key_up(phase, out),
            Phase::Arming(_) | Phase::Listening(_) => self.on_cancel(phase, out),
            other => other,
        }
    }

    pub(super) fn on_cancel(&mut self, phase: Phase, out: &mut Vec<Effect>) -> Phase {
        match phase {
            Phase::Idle | Phase::Inserted => phase,
            Phase::Arming(_) | Phase::Delivering { .. } => {
                out.push(Effect::Hide);
                self.enter(Phase::Idle, &[], out)
            }
            Phase::Listening(_) | Phase::Transcribing(_) => {
                out.extend([
                    Effect::HostCancel,
                    Effect::Hide,
                    Effect::Ended(EndReason::Escape),
                ]);
                self.enter(Phase::Idle, &[], out)
            }
            Phase::Kept(_) | Phase::Failed { retry: None, .. } => {
                out.push(Effect::Hide);
                self.enter(Phase::Idle, &[], out)
            }
            Phase::Failed { retry: Some(_), .. } => {
                out.extend([Effect::HostCancel, Effect::Hide]);
                self.enter(Phase::Idle, &[], out)
            }
        }
    }

    fn on_timer(&mut self, phase: Phase, timer: Timer, out: &mut Vec<Effect>) -> Phase {
        match (phase, timer) {
            (Phase::Arming(take), Timer::Threshold) => self.start_listening(take, out),
            (
                Phase::Failed {
                    retry,
                    pending: Some(take),
                },
                Timer::Threshold,
            ) => {
                if retry.is_some() {
                    out.push(Effect::HostCancel);
                }
                self.start_listening(take, out)
            }
            (phase @ Phase::Listening(_), Timer::Warn) => {
                out.extend([Effect::Cue(Cue::Warn), Effect::Show(Pill::Warning)]);
                phase
            }
            (Phase::Listening(take), Timer::Cap) => {
                self.finish_listening(take, EndReason::Cap, out)
            }
            (Phase::Transcribing(take), Timer::Backstop) => self.fail(take, Reason::Timeout, out),
            (Phase::Delivering { take, text }, Timer::Backstop) => self.on_delivered(
                Phase::Delivering {
                    take: take.clone(),
                    text,
                },
                take,
                Delivery::Failed,
                out,
            ),
            (Phase::Inserted, Timer::Fade) | (Phase::Kept(_), Timer::Linger) => {
                out.push(Effect::Hide);
                self.enter(Phase::Idle, &[], out)
            }
            (
                Phase::Failed {
                    retry: Some(_),
                    pending,
                },
                Timer::RetryExpiry,
            ) => {
                out.extend([Effect::HostCancel, Effect::Show(Pill::FailedExpired)]);
                // A new hold can be arming at the same time. Keep its threshold in this epoch.
                Phase::Failed {
                    retry: None,
                    pending,
                }
            }
            (phase, _) => phase,
        }
    }

    fn start_listening(&mut self, take: String, out: &mut Vec<Effect>) -> Phase {
        out.extend([
            Effect::HostStart(take.clone()),
            Effect::Cue(Cue::Start),
            Effect::Show(Pill::Listening),
        ]);
        self.enter(
            Phase::Listening(take),
            &[(Timer::Warn, WARN_MS), (Timer::Cap, CAP_MS)],
            out,
        )
    }

    /// The key was released or the cap was reached: the same ending, whichever came first.
    pub(super) fn finish_listening(
        &mut self,
        take: String,
        reason: EndReason,
        out: &mut Vec<Effect>,
    ) -> Phase {
        out.extend([
            Effect::HostStop(take.clone()),
            Effect::Cue(Cue::Stop),
            Effect::Show(Pill::Transcribing),
            Effect::Ended(reason),
        ]);
        self.enter(
            Phase::Transcribing(take),
            &[(Timer::Backstop, BACKSTOP_MS)],
            out,
        )
    }
}

#[path = "machine_outcome.rs"]
mod outcome;

#[cfg(test)]
#[path = "machine_ending_tests.rs"]
mod ending_tests;
#[cfg(test)]
#[path = "machine_guard_tests.rs"]
mod guard_tests;
#[cfg(test)]
#[path = "machine_tests.rs"]
mod tests;
