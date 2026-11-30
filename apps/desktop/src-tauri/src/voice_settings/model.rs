//! The person's voice preferences and the rules that make one valid.
//!
//! Why: preferences are device-local and read by native code (the hotkey) as well as the
//! Settings page, so the rules live once, here, and every writer goes through [`validate`].
//! Plain English: this file says what a voice preference can be. Nothing here touches disk.

use serde::{Deserialize, Serialize};

use crate::hotkey::{DictateKey, TalkKeys};
use crate::screen::ink::ScreenTool;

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
    /// The marking tool used when the talk key is held.
    pub screen_tool: ScreenTool,
    /// The spoken voice, or `None` for the one Exec chooses. Kept optional so a person who
    /// never picks one keeps following Exec's default as it changes.
    pub voice: Option<String>,
    /// Exec answers out loud. When off, voice only turns speech into text for the chat.
    pub spoken_replies: bool,
    /// Saying "Hey Exec" starts a hands-free call while Exec is running. Off until chosen, because it
    /// keeps the microphone open to the engine (which reports the phrase and never audio).
    pub wake_word: bool,
    /// Hold the dictation key to type what is said into the focused app.
    pub dictation: bool,
    /// The Control key held to dictate.
    pub dictate_key: DictateKey,
    /// A BCP-47 language to expect, or `None` to detect it, which also follows a change of language mid-sentence.
    pub dictation_language: Option<String>,
    /// Short sounds when dictation starts, stops or fails.
    pub dictation_sounds: bool,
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
            screen_tool: ScreenTool::default(),
            voice: None,
            spoken_replies: true,
            wake_word: false,
            dictation: true,
            dictate_key: DictateKey::default(),
            dictation_language: None,
            dictation_sounds: true,
        }
    }
}

/// A BCP-47 tag such as `hi` or `pt-BR`. It is sent to the transcription provider, so it is
/// checked here rather than trusted: 2 or 3 letters, then at most two subtags of 2 to 8 letters or digits.
pub fn valid_language(tag: &str) -> bool {
    let mut parts = tag.split('-');
    let primary = parts.next().unwrap_or_default();
    let subtags: Vec<&str> = parts.collect();
    (2..=3).contains(&primary.len())
        && primary.chars().all(|c| c.is_ascii_alphabetic())
        && subtags.len() <= 2
        && subtags.iter().all(|part| {
            (2..=8).contains(&part.len()) && part.chars().all(|c| c.is_ascii_alphanumeric())
        })
}

/// Refuse a preference the rest of the app cannot honour. Returns the message to show.
pub fn validate(preferences: &VoicePreferences) -> Result<(), &'static str> {
    if matches!(preferences.voice.as_deref(), Some(voice) if !VOICES.contains(&voice)) {
        return Err("That voice is not available.");
    }
    match preferences.dictation_language.as_deref() {
        Some(tag) if !valid_language(tag) => Err("That dictation language is not available."),
        _ => Ok(()),
    }
}

#[cfg(test)]
#[path = "model_tests.rs"]
mod tests;
