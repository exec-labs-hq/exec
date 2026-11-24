//! The person's voice preferences and the rules that make one valid.
//!
//! Why: preferences are device-local and read by native code (the hotkey) as well as the
//! Settings page, so the rules live once, here, and every writer goes through [`validate`].
//! Plain English: this file says what a voice preference can be. Nothing here touches disk.

use serde::{Deserialize, Serialize};

use crate::hotkey::TalkKeys;

/// Gemini Live voices offered by Settings. Keep in sync with the shared voice catalog.
pub const VOICES: [&str; 10] = [
    "Puck",
    "Achird",
    "Zephyr",
    "Aoede",
    "Kore",
    "Fenrir",
    "Leda",
    "Charon",
    "Sulafat",
    "Vindemiatrix",
];

/// Everything the person can set about talking to Exec.
///
/// `deny_unknown_fields` is deliberately absent: a file written by a newer build must still
/// load in an older one, so an unknown key is ignored rather than reset to defaults.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VoicePreferences {
    /// Voice is available by default. Capture still requires a talk-key or call action.
    pub enabled: bool,
    /// The two right-hand modifiers held together to talk. A file from an older build that
    /// stored a single key has no such field, so the default applies.
    pub talk_keys: TalkKeys,
    /// The spoken voice, or `None` for the one Exec chooses. Kept optional so a person who
    /// never picks one keeps following Exec's default as it changes.
    pub voice: Option<String>,
    /// Exec answers out loud. When off, voice only turns speech into text for the chat.
    pub spoken_replies: bool,
    /// Saying "Hey Exec" starts a hands-free call while Exec is running. Off until chosen, because it
    /// keeps the microphone open to the engine (which reports the phrase and never audio).
    pub wake_word: bool,
}

impl VoicePreferences {
    /// Whether the host should listen for the phrase: only when voice itself is on.
    pub fn wake_listening(&self) -> bool {
        self.enabled && self.wake_word
    }
}

impl Default for VoicePreferences {
    fn default() -> Self {
        Self {
            enabled: true,
            talk_keys: TalkKeys::default(),
            voice: None,
            spoken_replies: true,
            wake_word: false,
        }
    }
}

/// Refuse a preference the rest of the app cannot honour. Returns the message to show.
pub fn validate(preferences: &VoicePreferences) -> Result<(), &'static str> {
    match preferences.voice.as_deref() {
        Some(voice) if !VOICES.contains(&voice) => Err("That voice is not available."),
        _ => Ok(()),
    }
}

#[cfg(test)]
#[path = "model_tests.rs"]
mod tests;
