//! The person's voice preferences and the rules that make one valid.
//!
//! Why: preferences are device-local and read by native code (the hotkey) as well as the
//! Settings page, so the rules live once, here, and every writer goes through [`validate`].
//! Plain English: this file says what a voice preference can be. Nothing here touches disk.

use serde::{Deserialize, Serialize};

use crate::hotkey::TalkKeys;

/// Voices GPT-Live accepts. Checked against the live service, not guessed: every name here
/// started a session and an unknown name was refused.
pub const VOICES: [&str; 10] = [
    "marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse",
];

/// Everything the person can set about talking to Exec.
///
/// `deny_unknown_fields` is deliberately absent: a file written by a newer build must still
/// load in an older one, so an unknown key is ignored rather than reset to defaults.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VoicePreferences {
    /// Voice is off until the person turns it on, so nothing listens by surprise.
    pub enabled: bool,
    /// The two right-hand modifiers held together to talk. A file from an older build that
    /// stored a single key has no such field, so the default applies.
    pub talk_keys: TalkKeys,
    /// The spoken voice, or `None` for the one Exec chooses. Kept optional so a person who
    /// never picks one keeps following Exec's default as it changes.
    pub voice: Option<String>,
    /// Exec answers out loud. When off, voice only turns speech into text for the chat.
    pub spoken_replies: bool,
}

impl Default for VoicePreferences {
    fn default() -> Self {
        Self {
            enabled: false,
            talk_keys: TalkKeys::default(),
            voice: None,
            spoken_replies: true,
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
