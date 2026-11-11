//! Short sound cues for the push-to-talk key: one when listening starts, one when it ends.
//!
//! Why: a held key gives no feedback until the overlay renders; a tone confirms the press and the
//! release instantly, even when the person is looking at another app.
//! How it fits: `voice_keys` calls `play` from the OS key callback. `play` never blocks: it hands the
//! cue to one dedicated thread that owns the preloaded sounds (AppKit objects are not `Send`), and a
//! full queue drops the cue instead of waiting. Cues are best effort; a missing sound never affects voice.

use std::sync::mpsc::SyncSender;
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum VoiceCue {
    Start,
    Stop,
}

const START_WAV: &[u8] = include_bytes!("../sounds/voice-start.wav");
const STOP_WAV: &[u8] = include_bytes!("../sounds/voice-stop.wav");

/// Cues pending for the player thread. A key press cannot outrun this: presses are seconds apart.
const QUEUE_DEPTH: usize = 4;

static PLAYER: OnceLock<Option<SyncSender<VoiceCue>>> = OnceLock::new();

/// Decode both sounds now so the first press is as fast as the hundredth.
pub(crate) fn warm_up() {
    let _ = PLAYER.get_or_init(spawn_player);
}

/// Queue a cue. Safe to call from an OS callback: it never blocks and never panics.
pub(crate) fn play(cue: VoiceCue) {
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
            for cue in receiver {
                let sound = match cue {
                    VoiceCue::Start => &start,
                    VoiceCue::Stop => &stop,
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
            eprintln!("[voice-cues] sound could not be decoded");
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
        for wav in [START_WAV, STOP_WAV] {
            let seconds = wav_seconds(wav);
            assert!((0.05..=0.4).contains(&seconds), "cue is {seconds}s");
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn bundled_cues_decode_on_macos() {
        assert!(apple::load(START_WAV).is_some());
        assert!(apple::load(STOP_WAV).is_some());
    }
}
