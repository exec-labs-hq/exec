//! Short boundary sound cues for voice: waking from rest or toggling hands-free, stopping dictation
//! or warning on unheard speech, reassuring during a multi-second stall, and hanging up a call.
//!
//! Why: normal back-and-forth turns stay silent like human conversation; cues sound only at state
//! boundaries or stalls where someone looking at another app would otherwise be unsure.
//! How it fits: `bridge` and `talk_cues` call `play`. `play` never blocks: it hands the
//! cue to one dedicated thread that owns the preloaded sounds (AppKit objects are not `Send`), and a
//! full queue drops the cue instead of waiting. Cues are best effort; a missing sound never affects voice.

use std::sync::mpsc::SyncSender;
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum VoiceCue {
    Start,
    Stop,
    Thinking,
    End,
    Error,
}

const START_WAV: &[u8] = include_bytes!("../sounds/voice-start.wav");
const STOP_WAV: &[u8] = include_bytes!("../sounds/voice-stop.wav");
const THINKING_WAV: &[u8] = include_bytes!("../sounds/voice-thinking.wav");
const END_WAV: &[u8] = include_bytes!("../sounds/voice-end.wav");
const ERROR_WAV: &[u8] = include_bytes!("../sounds/voice-error.wav");

/// Cues pending for the player thread. A key press cannot outrun this: presses are seconds apart.
const QUEUE_DEPTH: usize = 4;

static PLAYER: OnceLock<Option<SyncSender<VoiceCue>>> = OnceLock::new();

#[cfg(test)]
thread_local! {
    static TEST_CUES: std::cell::RefCell<Option<Vec<VoiceCue>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) fn capture_cues(action: impl FnOnce()) -> Vec<VoiceCue> {
    TEST_CUES.with(|cues| *cues.borrow_mut() = Some(Vec::new()));
    action();
    TEST_CUES.with(|cues| cues.borrow_mut().take().unwrap())
}

/// Decode every sound now so the first press is as fast as the hundredth.
pub(crate) fn warm_up() {
    let _ = PLAYER.get_or_init(spawn_player);
}

/// Queue a cue. Safe to call from an OS callback: it never blocks and never panics.
pub(crate) fn play(cue: VoiceCue) {
    #[cfg(test)]
    if TEST_CUES.with(|cues| {
        if let Some(cues) = cues.borrow_mut().as_mut() {
            cues.push(cue);
            true
        } else {
            false
        }
    }) {
        return;
    }
    if let Some(sender) = PLAYER.get_or_init(spawn_player) {
        let _ = sender.try_send(cue);
    }
}

#[cfg(target_os = "macos")]
fn spawn_player() -> Option<SyncSender<VoiceCue>> {
    let (sender, receiver) = std::sync::mpsc::sync_channel(QUEUE_DEPTH);
    std::thread::Builder::new()
        .name("voice-cues".into())
        .spawn(move || {
            let start = apple::load(START_WAV);
            let stop = apple::load(STOP_WAV);
            let thinking = apple::load(THINKING_WAV);
            let end = apple::load(END_WAV);
            let error = apple::load(ERROR_WAV);
            for cue in receiver {
                let sound = match cue {
                    VoiceCue::Start => &start,
                    VoiceCue::Stop => &stop,
                    VoiceCue::Thinking => &thinking,
                    VoiceCue::End => &end,
                    VoiceCue::Error => &error,
                };
                if let Some(sound) = sound {
                    // `play` is a no-op while the same sound is still sounding.
                    sound.stop();
                    sound.play();
                }
            }
        })
        .ok()?;
    Some(sender)
}

#[cfg(not(target_os = "macos"))]
fn spawn_player() -> Option<SyncSender<VoiceCue>> {
    None
}

#[cfg(target_os = "macos")]
mod apple {
    use objc2::rc::Retained;
    use objc2::AllocAnyThread;
    use objc2_app_kit::NSSound;
    use objc2_foundation::NSData;

    pub(super) fn load(wav: &[u8]) -> Option<Retained<NSSound>> {
        let sound = NSSound::initWithData(NSSound::alloc(), &NSData::with_bytes(wav));
        if sound.is_none() {
            tracing::warn!(target: "voice-cues", "sound could not be decoded");
        }
        sound
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A cue must stay a quick blip: long enough to hear, short enough to never delay speech.
    fn wav_seconds(wav: &[u8]) -> f64 {
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        let rate = u32::from_le_bytes(wav[24..28].try_into().unwrap()) as f64;
        let bytes_per_frame = u16::from_le_bytes(wav[32..34].try_into().unwrap()) as f64;
        let data_len = (wav.len() - 44) as f64;
        data_len / bytes_per_frame / rate
    }

    #[test]
    fn bundled_cues_are_short_wav_files() {
        for wav in [START_WAV, STOP_WAV, THINKING_WAV, END_WAV, ERROR_WAV] {
            let seconds = wav_seconds(wav);
            assert!((0.05..=0.4).contains(&seconds), "cue is {seconds}s");
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn bundled_cues_decode_on_macos() {
        assert!(apple::load(START_WAV).is_some());
        assert!(apple::load(STOP_WAV).is_some());
        assert!(apple::load(THINKING_WAV).is_some());
        assert!(apple::load(END_WAV).is_some());
        assert!(apple::load(ERROR_WAV).is_some());
    }
}
