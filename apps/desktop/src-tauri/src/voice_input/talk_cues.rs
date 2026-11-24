//! What the person hears when hands-free starts or stops, when they talk after letting go, when
//! a question they asked is being worked on, when a call or summon fails, and when they hang up.
//!
//! Why: all of these happen while the person is talking and often looking elsewhere. The start cue means
//! the microphone opened, stop that it closed, thinking that a slow question is still in flight, and
//! error that voice could not connect or dropped. Cues are best effort.

use tauri::AppHandle;

use crate::ipc::{emit_all, EV_VOICE_UNHEARD};
use crate::state::SessionState;
use crate::voice_cues::{self, VoiceCue};

pub(super) fn hands_free_changed(was: bool, now: bool) {
    if was != now {
        voice_cues::play(if now { VoiceCue::Start } else { VoiceCue::Stop });
    }
}

/// Snapshot boundary cues: entering `Error` (or a fresh error payload) sounds the distinct error cue
/// and suppresses a simultaneous hands-free `Stop` so two cues never collide.
pub(super) fn snapshot_cues(
    was_state: SessionState,
    now_state: SessionState,
    was_hands_free: bool,
    now_hands_free: bool,
    fresh_error: bool,
) {
    if fresh_error || (was_state != SessionState::Error && now_state == SessionState::Error) {
        voice_cues::play(VoiceCue::Error);
    } else {
        hands_free_changed(was_hands_free, now_hands_free);
    }
}

/// The person kept talking after letting go of the talk keys: nothing they said was heard.
pub(super) fn unheard(app: &AppHandle) {
    voice_cues::play(VoiceCue::Stop);
    emit_all(app, EV_VOICE_UNHEARD, ());
}

/// A spoken question stalled for over two seconds with no audible answer yet.
pub(super) fn awaiting_reply() {
    voice_cues::play(VoiceCue::Thinking);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_cues::capture_cues;

    #[test]
    fn entering_error_plays_distinct_error_cue_without_colliding_stop_cue() {
        let cues = capture_cues(|| {
            snapshot_cues(
                SessionState::HandsfreeLocked,
                SessionState::Error,
                true,
                false,
                true,
            );
        });
        assert_eq!(cues, [VoiceCue::Error]);
    }

    #[test]
    fn repeated_unchanged_error_snapshot_does_not_replay_error_cue() {
        let cues = capture_cues(|| {
            snapshot_cues(
                SessionState::Error,
                SessionState::Error,
                false,
                false,
                false,
            );
        });
        assert!(cues.is_empty());
    }

    #[test]
    fn normal_hands_free_edges_keep_start_and_stop_cues() {
        assert_eq!(
            capture_cues(|| snapshot_cues(
                SessionState::Idle,
                SessionState::HandsfreeLocked,
                false,
                true,
                false
            )),
            [VoiceCue::Start]
        );
        assert_eq!(
            capture_cues(|| snapshot_cues(
                SessionState::HandsfreeLocked,
                SessionState::Idle,
                true,
                false,
                false
            )),
            [VoiceCue::Stop]
        );
    }
}
