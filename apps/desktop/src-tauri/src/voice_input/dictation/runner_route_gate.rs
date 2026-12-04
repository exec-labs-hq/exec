//! Which events of a take may still be believed after the dictation key or provider changed.
//!
//! Why: a take's audio and words belong to the provider it started with. If the key changed
//! mid-take, a late transcript or paste must not reach the person's app, so every event that
//! would advance the take becomes an Escape instead.
//! How it fits: the runner worker calls [`gate`] on each event with the readiness it just read.

use super::super::model::{Event, Timer, UserAction};
use crate::oss::DictationReadiness;

/// `take_route` is the route the take started under, if one is in progress.
pub(super) fn gate(event: Event, take_route: Option<u64>, readiness: DictationReadiness) -> Event {
    match event {
        // The hold threshold decides whether this press becomes a take at all.
        Event::Timer {
            timer: Timer::Threshold,
            ..
        } if !matches!(readiness, DictationReadiness::Ready(_)) => Event::Escape,
        Event::KeyUp
        | Event::Timer {
            timer: Timer::Cap, ..
        }
        | Event::Action(UserAction::Retry | UserAction::Copy)
        | Event::Result { .. }
        | Event::Failed { .. }
        | Event::Delivered { .. }
            if take_route.is_some_and(|route| readiness != DictationReadiness::Ready(route)) =>
        {
            Event::Escape
        }
        _ => event,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_input::dictation::model::{Delivery, Reason};

    fn late_events() -> Vec<Event> {
        vec![
            Event::KeyUp,
            Event::Timer {
                timer: Timer::Cap,
                epoch: 1,
            },
            Event::Action(UserAction::Retry),
            Event::Action(UserAction::Copy),
            Event::Result {
                take: "t".into(),
                text: "words".into(),
            },
            Event::Failed {
                take: "t".into(),
                reason: Reason::Upstream,
            },
            Event::Delivered {
                take: "t".into(),
                outcome: Delivery::Inserted,
            },
        ]
    }

    #[test]
    fn a_take_whose_key_changed_or_is_syncing_loses_every_late_event() {
        for readiness in [
            DictationReadiness::Ready(8),
            DictationReadiness::Syncing,
            DictationReadiness::Unconfigured,
        ] {
            for event in late_events() {
                assert_eq!(
                    gate(event, Some(7), readiness),
                    Event::Escape,
                    "{readiness:?}"
                );
            }
        }
    }

    #[test]
    fn a_take_on_the_current_route_keeps_its_events() {
        for event in late_events() {
            let kept = gate(event.clone(), Some(7), DictationReadiness::Ready(7));
            assert_eq!(kept, event);
        }
    }

    #[test]
    fn events_without_a_take_in_progress_pass_through() {
        for event in late_events() {
            assert_eq!(
                gate(event.clone(), None, DictationReadiness::Syncing),
                event
            );
        }
    }

    #[test]
    fn the_hold_threshold_only_starts_a_take_when_the_key_is_ready() {
        let threshold = Event::Timer {
            timer: Timer::Threshold,
            epoch: 1,
        };
        assert_eq!(
            gate(threshold.clone(), None, DictationReadiness::Syncing),
            Event::Escape
        );
        assert_eq!(
            gate(threshold.clone(), None, DictationReadiness::Unconfigured),
            Event::Escape
        );
        assert_eq!(
            gate(threshold.clone(), None, DictationReadiness::Ready(7)),
            threshold
        );
    }
}
