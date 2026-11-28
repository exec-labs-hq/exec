//! Device-local voice preferences: one source for Settings, the hotkey, and voice startup.
//!
//! Why: the talk keys are read by native code on the input path while the Settings page edits
//! it, and "is voice on" is decided at launch. Both read this one state, so they cannot disagree.
//! How it fits: Settings page -> `voice_settings_set` -> validate -> file -> shared hotkey config.
//! Plain English: this is where "which keys do I hold, which voice, is it on" is kept.

mod file;
mod model;
pub mod preview;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

pub use model::{VoicePreferences, VOICES};

use crate::hotkey::HotkeyConfig;
use crate::reliability::ServiceError;
use crate::voice_input::console_only;

const FILE_NAME: &str = "voice-settings.json";

/// Whether Voice Input started with this launch. Set once at startup from the saved
/// preferences (on by default), so a change applies after Exec restarts: the tray menu, the
/// hotkey source and the host are all built from this one answer.
static VOICE_INPUT_ENABLED: AtomicBool = AtomicBool::new(false);

pub fn voice_input_enabled() -> bool {
    VOICE_INPUT_ENABLED.load(Ordering::Relaxed)
}

pub fn set_voice_input_enabled(enabled: bool) {
    VOICE_INPUT_ENABLED.store(enabled, Ordering::Relaxed);
}

/// The current preferences, their file, and the hotkey choice derived from them.
pub struct VoiceSettingsState {
    path: PathBuf,
    current: Mutex<VoicePreferences>,
    hotkey: Arc<HotkeyConfig>,
    /// What the voice host last said about the wake phrase; `None` until it has said anything.
    wake_status: Mutex<Option<&'static str>>,
}

impl VoiceSettingsState {
    /// Read the saved preferences (or the defaults) and prime the hotkey from them.
    pub fn open(data_root: &Path) -> Self {
        let path = data_root.join(FILE_NAME);
        let current = file::load(&path);
        let hotkey = Arc::new(HotkeyConfig::new(current.talk_keys));
        hotkey.set_dictate(current.dictation.then_some(current.dictate_key));
        Self {
            path,
            current: Mutex::new(current),
            hotkey,
            wake_status: Mutex::new(None),
        }
    }

    pub fn get(&self) -> VoicePreferences {
        self.lock().clone()
    }

    /// The live hotkey choice. The tap thread holds this and sees a change on the next key event.
    pub fn hotkey(&self) -> Arc<HotkeyConfig> {
        self.hotkey.clone()
    }

    /// Validate, save, then apply. Saving comes first so the running app is never ahead of
    /// the disk: a failed write changes nothing the person can observe.
    pub fn set(&self, next: VoicePreferences) -> Result<VoicePreferences, ServiceError> {
        model::validate(&next)
            .map_err(|message| ServiceError::new("invalid_arguments", message, false))?;
        let mut current = self.lock();
        file::save(&self.path, &next).map_err(|_| {
            ServiceError::new(
                "storage_unavailable",
                "Exec could not save your voice settings. Try again.",
                true,
            )
        })?;
        self.hotkey.set(next.talk_keys);
        self.hotkey
            .set_dictate(next.dictation.then_some(next.dictate_key));
        *current = next.clone();
        Ok(next)
    }

    pub fn wake_status(&self) -> Option<&'static str> {
        *self
            .wake_status
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub fn set_wake_status(&self, status: Option<&'static str>) {
        *self
            .wake_status
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = status;
    }

    /// A poisoned lock only means another thread panicked mid-read; the value is still whole.
    fn lock(&self) -> std::sync::MutexGuard<'_, VoicePreferences> {
        self.current.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// What Settings shows: the saved choices, whether voice is running right now, and the voices
/// on offer.
///
/// `active` differs from `preferences.enabled` after the person flips it: voice starts or stops
/// with the app, so the page needs both to say "restart to apply" at the right moment and no
/// other. The voice list comes from here so the page can never offer one the app refuses.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettingsView {
    pub preferences: VoicePreferences,
    pub active: bool,
    pub voices: &'static [&'static str],
    /// Whether the wake phrase is being listened for, or `None` until the voice host has said.
    /// `unsupported` means this build has no model, so Settings should not offer the choice.
    pub wake_status: Option<&'static str>,
}

fn view(preferences: VoicePreferences, wake_status: Option<&'static str>) -> VoiceSettingsView {
    VoiceSettingsView {
        preferences,
        active: voice_input_enabled(),
        voices: &VOICES,
        wake_status,
    }
}

fn forbidden(message: String) -> ServiceError {
    ServiceError::new("forbidden", message, false)
}

/// The saved voice preferences.
#[tauri::command(rename_all = "snake_case")]
pub fn voice_settings_get<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    state: tauri::State<'_, Arc<VoiceSettingsState>>,
) -> Result<VoiceSettingsView, ServiceError> {
    console_only(&webview).map_err(forbidden)?;
    Ok(view(state.get(), state.wake_status()))
}

/// Replace the voice preferences. The whole object is sent so two quick edits cannot merge badly.
#[tauri::command(rename_all = "snake_case")]
pub async fn voice_settings_set<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    state: tauri::State<'_, Arc<VoiceSettingsState>>,
    slot: tauri::State<'_, Arc<crate::BridgeSlot>>,
    preferences: VoicePreferences,
) -> Result<VoiceSettingsView, ServiceError> {
    console_only(&webview).map_err(forbidden)?;
    let state = state.inner().clone();
    let previous = state.get();
    let previous_voice = previous.voice.clone();
    let previous_wake = previous.wake_listening();
    // The write is a few milliseconds of disk IO; keep it off the async runtime.
    let writer = state.clone();
    let saved = tauri::async_runtime::spawn_blocking(move || writer.set(preferences))
        .await
        .map_err(|_| ServiceError::internal())??;
    // Spoken replies take effect on the open conversation at once. With voice off there is no
    // host to tell, and the next bind carries the saved value.
    if let Some(bridge) = slot.get("set_spoken_replies") {
        bridge.set_spoken_replies(saved.spoken_replies);
    }
    // A new voice reaches the open conversation at once too, instead of at the next chat switch.
    if saved.voice != previous_voice {
        if let Some(bridge) = slot.get("set_voice") {
            // No saved voice sends empty, which the voice host reads as its own default.
            bridge
                .set_voice(saved.voice.clone().unwrap_or_default())
                .await;
        }
    }
    // Listening starts or stops at once, rather than at the next launch. Without microphone access
    // it is not started, and the status returned below says so.
    if saved.wake_listening() != previous_wake {
        let granted = crate::voice_input::wake::microphone_granted().await;
        crate::voice_input::wake::apply(&state, &slot, granted);
    }
    Ok(view(saved, state.wake_status()))
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
