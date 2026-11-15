//! Reading and writing the preferences file.
//!
//! Why: preferences must survive a crash mid-write and a hand-edited or damaged file must
//! never stop Exec from starting. Plain English: one small JSON file in the app data folder.
//! A write replaces the whole file in one step, and a file that cannot be read is set aside
//! (not deleted) while Exec starts with the defaults.

use std::fs;
use std::io::{self, Write};
use std::path::Path;

use super::model::{validate, VoicePreferences};

/// A real file is a few hundred bytes. Refusing a large one keeps a wrong file from being read
/// whole into memory at startup.
const MAX_FILE_BYTES: u64 = 64 * 1024;
const LEGACY_VOICES: [&str; 10] = [
    "marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse",
];

/// The saved preferences, or the defaults when there is nothing usable.
///
/// A missing file is the normal first run. An unreadable or invalid one is moved aside to
/// `<name>.corrupt` so the person's text is not lost, and a warning names only the file.
pub fn load(path: &Path) -> VoicePreferences {
    match read(path) {
        Ok(preferences) => preferences,
        Err(error) if error.kind() == io::ErrorKind::NotFound => VoicePreferences::default(),
        Err(error) => {
            eprintln!(
                "[voice-settings] {} is unusable ({}); using defaults",
                path.display(),
                error.kind()
            );
            if error.kind() == io::ErrorKind::InvalidData {
                let _ = fs::rename(path, path.with_extension("json.corrupt"));
            }
            VoicePreferences::default()
        }
    }
}

fn read(path: &Path) -> io::Result<VoicePreferences> {
    if fs::metadata(path)?.len() > MAX_FILE_BYTES {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "file too large"));
    }
    let bytes = fs::read(path)?;
    let mut preferences: VoicePreferences = serde_json::from_slice(&bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "not valid preferences"))?;
    // A provider migration changes only the voice. Preserve enabled state, shortcuts and replies,
    // and leave the original file intact until the person's next explicit save.
    if preferences
        .voice
        .as_deref()
        .is_some_and(|voice| LEGACY_VOICES.contains(&voice))
    {
        preferences.voice = None;
    }
    validate(&preferences)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "a value is not allowed"))?;
    Ok(preferences)
}

/// Replace the file with `preferences` so a reader sees the old or the new content, never half.
pub fn save(path: &Path, preferences: &VoicePreferences) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(preferences)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "not serializable"))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let staging = path.with_extension("json.tmp");
    let mut file = fs::File::create(&staging)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&staging, path).inspect_err(|_| {
        let _ = fs::remove_file(&staging);
    })
}

#[cfg(test)]
#[path = "file_tests.rs"]
mod tests;
