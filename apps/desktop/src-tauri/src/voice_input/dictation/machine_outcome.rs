//! How a take ends: the host's answer, a failure, the paste result and the pill's buttons.
//!
//! Why: the first half of a take (key, threshold, listening) and its ending change for different
//! reasons, so they sit in two files. Both are one `impl Machine` and share its private phases.

use super::{Machine, Phase};
use crate::voice_input::dictation::model::*;

impl Machine {
    pub(super) fn on_result(
        &mut self,
        phase: Phase,
        take: String,
        text: String,
        out: &mut Vec<Effect>,
    ) -> Phase {
        match phase {
            Phase::Transcribing(current) if current == take => {
                if text.trim().is_empty() {
                    out.push(Effect::Hide);
                    return self.enter(Phase::Idle, &[], out);
                }
                out.push(Effect::Deliver {
                    take: take.clone(),
                    text: text.clone(),
                });
                self.enter(
                    Phase::Delivering { take, text },
                    &[(Timer::Backstop, DELIVERY_MS)],
                    out,
                )
            }
            other => other,
        }
    }

    pub(super) fn on_failed(
        &mut self,
        phase: Phase,
        take: String,
        reason: Reason,
        out: &mut Vec<Effect>,
    ) -> Phase {
        match phase {
            Phase::Listening(current) | Phase::Transcribing(current) if current == take => {
                self.fail(take, reason, out)
            }
            other => other,
        }
    }

    pub(super) fn fail(&mut self, take: String, reason: Reason, out: &mut Vec<Effect>) -> Phase {
        out.extend([
            Effect::Cue(Cue::Error),
            Effect::Show(Pill::Failed),
            Effect::Notify(reason),
            Effect::Ended(EndReason::Error),
        ]);
        self.enter(
            Phase::Failed {
                retry: Some(take),
                pending: None,
            },
            &[(Timer::RetryExpiry, RETRY_AUDIO_MS)],
            out,
        )
    }

    pub(super) fn on_delivered(
        &mut self,
        phase: Phase,
        take: String,
        outcome: Delivery,
        out: &mut Vec<Effect>,
    ) -> Phase {
        match phase {
            Phase::Delivering {
                take: current,
                text,
            } if current == take => {
                out.push(Effect::Delivered(outcome));
                if outcome == Delivery::Inserted {
                    out.push(Effect::Show(Pill::Inserted));
                    self.enter(Phase::Inserted, &[(Timer::Fade, FADE_MS)], out)
                } else {
                    // No field to paste into: the words go to the clipboard at once and the pill
                    // says so, rather than waiting for a button press that may never come.
                    out.push(Effect::Show(Pill::NoField));
                    out.push(Effect::Copy(text.clone()));
                    self.enter(Phase::Kept(text), &[(Timer::Linger, KEPT_MS)], out)
                }
            }
            other => other,
        }
    }

    pub(super) fn on_action(
        &mut self,
        phase: Phase,
        action: UserAction,
        out: &mut Vec<Effect>,
    ) -> Phase {
        match (phase, action) {
            (phase @ Phase::Kept(_), UserAction::Copy) => {
                if let Phase::Kept(text) = &phase {
                    out.push(Effect::Copy(text.clone()));
                }
                phase
            }
            (
                phase @ (Phase::Transcribing(_) | Phase::Kept(_) | Phase::Failed { .. }),
                UserAction::Dismiss,
            ) => self.on_cancel(phase, out),
            (
                Phase::Failed {
                    retry: Some(take), ..
                },
                UserAction::Retry,
            ) => {
                out.extend([
                    Effect::HostRetry(take.clone()),
                    Effect::Show(Pill::Transcribing),
                ]);
                self.enter(
                    Phase::Transcribing(take),
                    &[(Timer::Backstop, BACKSTOP_MS)],
                    out,
                )
            }
            (phase, _) => phase,
        }
    }
}
