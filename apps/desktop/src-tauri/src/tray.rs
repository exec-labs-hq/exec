//! Native menu-bar actions for the currently owned voice session.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tauri::menu::{Menu, MenuBuilder, MenuItem, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager};

use crate::state::{AppState, Mode, SessionState};
use crate::voice_input::bridge::VoiceInputBridge;
use crate::BridgeSlot;

mod session;

const TRAY_ID: &str = "exec-tray";
const CONSOLE_ID: &str = "tray_open_console";

const COPY_DICTATION_ID: &str = "tray_copy_dictation";
struct DictationCopy(MenuItem<tauri::Wry>);

pub(crate) fn set_dictation_copy_available(app: &AppHandle, kept: bool) {
    let handle = app.clone();
    if app
        .run_on_main_thread(move || {
            if let Some(item) = handle.try_state::<DictationCopy>() {
                if item.0.set_enabled(kept).is_err() {
                    tracing::warn!(target: "dictation", "dictation copy menu could not update");
                }
            }
        })
        .is_err()
    {
        tracing::warn!(target: "dictation", "dictation copy menu update could not queue");
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum VoiceMenu {
    Starting,
    Unavailable,
    Ready,
    Recording,
    Call,
    Busy,
}

impl VoiceMenu {
    fn from_bridge(bridge: &VoiceInputBridge, snapshot: &AppState) -> Self {
        let mode = Self::from_session(snapshot, bridge.has_live_call());
        if !bridge.ready_info().engine_ok && mode != Self::Call {
            Self::Unavailable
        } else {
            mode
        }
    }

    fn without_bridge(booting: bool) -> Self {
        if booting {
            Self::Starting
        } else {
            Self::Unavailable
        }
    }

    fn from_session(snapshot: &AppState, live_call: bool) -> Self {
        use SessionState::*;
        match (snapshot.state, snapshot.mode) {
            (Error, _) if !live_call => Self::Unavailable,
            (Error, _) => Self::Call,
            (_, Some(Mode::HandsFree)) | (HandsfreeLocked | OnCall, _) => Self::Call,
            (Listening | PttCapture | PttArming, _) => Self::Recording,
            (_, _) if live_call => Self::Call,
            (Idle, _) => Self::Ready,
            _ => Self::Busy,
        }
    }

    fn actions(self) -> &'static [(Action, bool)] {
        use Action::*;
        match self {
            Self::Starting => &[(Starting, false)],
            Self::Unavailable => &[(Retry, true)],
            Self::Ready => &[(Record, true), (StartCall, true)],
            Self::Recording => &[(Send, true), (StartCall, false)],
            Self::Call => &[(Record, false), (EndCall, true)],
            Self::Busy => &[(Record, false), (StartCall, false)],
        }
    }

    fn allows(self, action: Action) -> bool {
        self.actions()
            .iter()
            .any(|&(item, enabled)| item == action && enabled)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Action {
    Starting,
    Retry,
    Record,
    Send,
    StartCall,
    EndCall,
}

impl Action {
    fn id(self) -> &'static str {
        match self {
            Self::Starting => "tray_starting_voice",
            Self::Retry => "tray_retry_voice",
            Self::Record => "tray_record_prompt",
            Self::Send => "tray_send_recording",
            Self::StartCall => "tray_start_call",
            Self::EndCall => "tray_end_call",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Starting => "Starting Voice…",
            Self::Retry => "Retry Voice",
            Self::Record => "Voice Message",
            Self::Send => "Send Message",
            Self::StartCall => "Live Voice",
            Self::EndCall => "End Live Voice",
        }
    }

    fn starts_capture(self) -> bool {
        matches!(self, Self::Record | Self::StartCall)
    }
}

struct VoiceTray {
    slot: Arc<BridgeSlot>,
    menu: Mutex<Option<VoiceMenu>>,
    pending: AtomicBool,
    refreshing: AtomicBool,
}

fn unlocked_voice_menu(unlocked: bool, menu: VoiceMenu) -> Option<VoiceMenu> {
    unlocked.then_some(menu)
}

fn current_voice_menu(app: &AppHandle, slot: &BridgeSlot) -> Option<VoiceMenu> {
    let unlocked = app
        .try_state::<Arc<crate::voice_settings::VoiceSettingsState>>()
        .is_some_and(|s| s.voice_unlocked());
    unlocked_voice_menu(
        unlocked,
        slot.ready_voice().map_or_else(
            || VoiceMenu::without_bridge(slot.booting.load(Ordering::Acquire)),
            |bridge| {
                let snapshot = bridge.state_rx().borrow().clone();
                VoiceMenu::from_bridge(&bridge, &snapshot)
            },
        ),
    )
}

fn menu(app: &AppHandle, voice: Option<VoiceMenu>) -> tauri::Result<Menu<tauri::Wry>> {
    let console = MenuItemBuilder::with_id(CONSOLE_ID, "Open Console").build(app)?;
    let quit = PredefinedMenuItem::quit(app, Some("Quit Exec"))?;
    let mut builder = MenuBuilder::new(app);
    if let Some(voice) = voice {
        for &(action, enabled) in voice.actions() {
            let item = MenuItemBuilder::with_id(action.id(), action.label())
                .enabled(enabled)
                .build(app)?;
            builder = builder.item(&item);
        }
        builder = builder.separator();
        if let Some(copy) = app.try_state::<DictationCopy>() {
            builder = builder.item(&copy.0).separator();
        }
    }
    builder.item(&console).separator().item(&quit).build()
}

pub(crate) fn build(app: &AppHandle, slot: Arc<BridgeSlot>) -> tauri::Result<()> {
    let copy = MenuItemBuilder::with_id(COPY_DICTATION_ID, "Copy last dictation")
        .enabled(false)
        .build(app)?;
    app.manage(DictationCopy(copy));
    let enabled = crate::voice_settings::voice_input_enabled();
    let voice = enabled.then(|| current_voice_menu(app, &slot)).flatten();
    let tray_menu = menu(app, voice)?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&tray_menu)
        .show_menu_on_left_click(true)
        .tooltip("Exec")
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == COPY_DICTATION_ID {
                crate::voice_input::dictation::copy_last(app);
            } else if id == CONSOLE_ID {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    session::open_console(&app).await;
                });
            } else if let Some(action) = [
                Action::Retry,
                Action::Record,
                Action::Send,
                Action::StartCall,
                Action::EndCall,
            ]
            .into_iter()
            .find(|action| action.id() == id)
            {
                session::click(app, action);
            }
        });
    tray = match app.default_window_icon() {
        Some(icon) => tray.icon(icon.clone()),
        None => tray.title("Exec"),
    };
    tray.build(app)?;
    if enabled {
        app.manage(Arc::new(VoiceTray {
            slot,
            menu: Mutex::new(voice),
            pending: AtomicBool::new(false),
            refreshing: AtomicBool::new(false),
        }));
    }
    Ok(())
}

/// Project only the current runtime onto native menu items. Changing the item IDs with its
/// label ensures an already-open menu cannot turn an old start click into a stop, or vice versa.
pub(crate) fn refresh(app: &AppHandle) {
    let Some(tray) = app.try_state::<Arc<VoiceTray>>() else {
        return;
    };
    let tray = tray.inner().clone();
    if tray.refreshing.swap(true, Ordering::AcqRel) {
        return;
    }
    let main = app.clone();
    let queued = tray.clone();
    if app
        .run_on_main_thread(move || {
            // Clear before reading the current state. A concurrent snapshot can schedule one more refresh.
            queued.refreshing.store(false, Ordering::Release);
            let Some(icon) = main.tray_by_id(TRAY_ID) else {
                return;
            };
            let latest = current_voice_menu(&main, &queued.slot);
            let Ok(mut shown) = queued.menu.lock() else {
                return;
            };
            if *shown != latest
                && menu(&main, latest).is_ok_and(|menu| icon.set_menu(Some(menu)).is_ok())
            {
                *shown = latest;
            }
        })
        .is_err()
    {
        tray.refreshing.store(false, Ordering::Release);
    }
}

#[cfg(test)]
#[path = "tray_tests.rs"]
mod tests;
