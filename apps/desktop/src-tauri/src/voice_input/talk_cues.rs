//! What the person hears when hands-free starts or stops, when they talk after letting go, when
//! a question they asked is being worked on, and when they hang up.
//!
//! Why: all three happen while the person is talking and often looking elsewhere. The start cue means
//! the microphone opened and the stop cue that it closed, so entering hands-free (by holding the key
//! in silence or by pressing Command with it) plays start, leaving it plays stop, and talking after letting go
//! plays stop again ("not listening") while every window shows a hint. Cues are best effort.

use tauri::AppHandle;

use crate::ipc::{emit_all, EV_VOICE_UNHEARD};
use crate::voice_cues::{self, VoiceCue};

pub(super) fn hands_free_changed(was: bool, now: bool) {
    if was != now {
        voice_cues::play(if now { VoiceCue::Start } else { VoiceCue::Stop });
    }
}

/// The person kept talking after letting go of the talk keys: nothing they said was heard.
pub(super) fn unheard(app: &AppHandle) {
    voice_cues::play(VoiceCue::Stop);
    emit_all(app, EV_VOICE_UNHEARD, ());
}

/// A spoken question stalled for over two seconds with no audible answer yet. Sent at most once per
/// question so normal conversational turns stay silent while slow tool/network waits reassure the person.
pub(super) fn awaiting_reply() {
    voice_cues::play(VoiceCue::Thinking);
}
