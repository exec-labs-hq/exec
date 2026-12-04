//! Device-local voice preferences and lease-fenced voice unlock state.

mod file;
mod lease;
mod model;
pub mod preview;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use tauri::Manager;

use crate::hotkey::HotkeyConfig;
use crate::reliability::ServiceError;
use crate::voice_input::console_only;
pub(crate) use lease::{lock_voice_for_app, lock_voice_if_paused};
use lease::{LockChangeHook, VoiceUnlockLease};
pub use model::{VoicePreferences, VOICES};

const FILE_NAME: &str = "voice-settings.json";

/// Whether Voice Input started with this launch, set once at startup from saved preferences.
static VOICE_INPUT_ENABLED: AtomicBool = AtomicBool::new(false);

pub fn voice_input_enabled() -> bool {
    VOICE_INPUT_ENABLED.load(Ordering::Relaxed)
}

pub fn set_voice_input_enabled(enabled: bool) {
    VOICE_INPUT_ENABLED.store(enabled, Ordering::Relaxed);
}

/// The current preferences, their file, and the lease-fenced hotkey state derived from them.
pub struct VoiceSettingsState {
    path: PathBuf,
    current: Mutex<VoicePreferences>,
    hotkey: Arc<HotkeyConfig>,
    lease: Mutex<VoiceUnlockLease>,
    on_lock_change: Mutex<Option<LockChangeHook>>,
    /// What the voice host last said about the wake phrase; `None` until it has said anything.
    wake_status: Mutex<Option<&'static str>>,
}

impl VoiceSettingsState {
    /// Read the saved preferences (or the defaults) and prime the hotkey from them.
    pub fn open(data_root: &Path) -> Self {
        let path = data_root.join(FILE_NAME);
        let current = file::load(&path);
        let hotkey = Arc::new(HotkeyConfig::new(current.talk_keys));
        hotkey.set_dictate((current.enabled && current.dictation).then_some(current.dictate_key));
        Self {
            path,
            current: Mutex::new(current),
            hotkey,
            lease: Mutex::new(VoiceUnlockLease::default()),
            on_lock_change: Mutex::new(None),
            wake_status: Mutex::new(None),
        }
    }
    pub fn get(&self) -> VoicePreferences {
        self.lock().clone()
    }

    pub(crate) fn screen_tool(&self) -> crate::screen::ink::ScreenTool {
        self.lock().screen_tool
    }

    /// The live hotkey choice. The tap thread holds this and sees a change on the next key event.
    pub fn hotkey(&self) -> Arc<HotkeyConfig> {
        self.hotkey.clone()
    }

    /// Validate, save, then apply so disk is never behind live state.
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
            .set_dictate((next.enabled && next.dictation).then_some(next.dictate_key));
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

    fn lock(&self) -> std::sync::MutexGuard<'_, VoicePreferences> {
        self.current.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Settings payload: saved preferences, live active flag, offered voices, and wake status.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettingsView {
    pub preferences: VoicePreferences,
    pub active: bool,
    pub voices: &'static [&'static str],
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

fn cancel_dictation_if_disabled<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    saved: &VoicePreferences,
) {
    if !saved.dictation || !saved.enabled {
        crate::voice_input::dictation::cancel_for_runtime(app);
    }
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

/// Lock or unlock voice under a monotonic renderer lease. Releases and Escape still pass while
/// locked; native reload/sign-out/hide resets clear the lease epoch.
#[tauri::command(rename_all = "snake_case")]
pub async fn voice_keys_pause<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    state: tauri::State<'_, Arc<VoiceSettingsState>>,
    slot: tauri::State<'_, Arc<crate::BridgeSlot>>,
    paused: bool,
    lease: Option<u64>,
) -> Result<(), ServiceError> {
    console_only(&webview).map_err(forbidden)?;
    state.apply_voice_lease(paused, lease);
    let now_paused = state.keys_paused();
    if now_paused {
        if let Some(bridge) = slot.ready_voice() {
            bridge.set_wake_listening(false);
            let _ = bridge.end_session().await;
        }
    } else {
        crate::voice_input::onboarding::reset_async(webview.app_handle()).await;
    }
    state.notify_lock_change(!now_paused);
    Ok(())
}

/// Replace the voice preferences and push live updates to the active voice host.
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
    let writer = state.clone();
    let saved = tauri::async_runtime::spawn_blocking(move || writer.set(preferences))
        .await
        .map_err(|_| ServiceError::internal())??;
    cancel_dictation_if_disabled(webview.app_handle(), &saved);
    if let Some(bridge) = slot.get("set_spoken_replies") {
        bridge.set_spoken_replies(saved.spoken_replies);
    }
    if saved.voice != previous_voice {
        if let Some(bridge) = slot.get("set_voice") {
            bridge
                .set_voice(saved.voice.clone().unwrap_or_default())
                .await;
        }
    }
    if saved.wake_listening() != previous_wake {
        let granted = crate::voice_input::wake::microphone_granted().await;
        crate::voice_input::wake::sync_listening(webview.app_handle(), granted);
    }
    Ok(view(saved, state.wake_status()))
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
