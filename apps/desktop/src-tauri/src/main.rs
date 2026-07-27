//! Composition root — the only file that knows every module. This IS the
//! architecture diagram (report §5, §11.2), "one brain, one contract":
//!
//! ```text
//!   right Option key ───────┐                               ┌→ overlay (the pill)
//!   tray menu ──────────────┼→ SidecarBridge (sidecar/) ────┤   show/hide/resize
//!   webview invokes (×13) ──┘   ⇄ tsx src/sidecar/main.ts   ├→ console    (on demand)
//!                               │ AppState watch channel    └→ toast  (8 s peek)
//!                               ▼
//!     audio: execd (the TS core's own engine) — the bridge forwards `audio:level`
//!     plus:  context/ focused-app watcher — "don't wake over password managers"
//! ```
//!
//! Why: every other module is deliberately ignorant of its neighbors (the
//! bridge knows nothing about windows, the tray nothing about the sidecar's
//! pipes). This file is the switchboard: delete it and the app is four
//! modules staring at each other in silence. All wiring changes happen here,
//! in exactly one place.
//! How it fits: OS + webview inputs → `SidecarBridge` methods (the ONLY
//! brain — the TS core child process) → `AppState` watch channel → this file
//! moves windows to match; data events (`ipc.rs`) flow to the webviews
//! straight from the bridge's reader thread.
//!
//! Plain English: when the app starts, this file plugs everything in — the
//! "which app is in front?" helper, the menu-bar icon, and the summon keys
//! first, and then the Exec Console/onboarding window becomes the visible desktop app
//! while the brain (the TypeScript helper program) finishes waking up in the
//! background, so a slow brain never freezes the menu bar; presses that land
//! in those first seconds are noted in the log and dropped. If the
//! brain won't start at all, the app still boots: the pill shows an error
//! face with the exact reason, and the log says how to fix it. Once the
//! brain is up, little background loops run forever: one watches the
//! situation board and shows/hides/resizes the pill to match. The Exec Console is the
//! normal desktop control center after onboarding; the pill is the separate
//! voice surface that appears only when summoned. A second loop pops the
//! top-right toast for eight seconds when a background task reports in
//! (loudness for the pill's waveform arrives straight from the brain). The
//! voice keys are physical and deterministic:
//! hold right Option to capture, release to send, right Option + right Command
//! for hands-free, and Escape to end voice.

// Hide the console window on Windows release builds; harmless elsewhere.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod context;
mod fs;
mod git;
// Modifier-only summon source: macOS right Option key.
mod hotkey;
mod ipc;
mod operation;
mod overlay;
// macOS privacy-grant deep links + screen-grant detection (onboarding step 2).
mod permissions;
mod pty;
pub mod reliability;
mod repository_operations;
mod workspace_paths;
// Host↔TS-core sidecar seam: NDJSON protocol + the bridge process manager.
mod sidecar;
mod state;
mod store;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Listener, LogicalPosition, Manager, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tokio::sync::watch;

use context::FocusedApp;
use ipc::ErrorEvent;
use reliability::ServiceError;
use sidecar::bridge::{SidecarBridge, WriteAcceptance};
use state::{AppState, Mode, SessionState};

// --- tuning constants ----------------------------------------------------------

/// How long a background-task toast stays on screen before auto-hiding.
const TOAST_SECS: u64 = 8;

/// Exec keeps its runtime implementation detail invisible while it makes a
/// small, bounded recovery attempt. An exhausted cycle is surfaced as an Exec
/// recovery state, not as a stream of technical startup failures.
const CORE_START_ATTEMPTS: u8 = 3;
const CORE_RETRY_BACKOFF: [Duration; 2] = [Duration::from_millis(300), Duration::from_secs(1)];

/// "Snooze for the rest of today", approximated as 12 h — std has no local
/// calendar, and a timezone crate isn't worth adding for a menu item yet.
const SNOOZE_TODAY_MINS: u64 = 12 * 60;

// --- the brain slot ---------------------------------------------------------------

/// Late-binding holder for the sidecar bridge (the one brain). setup()
/// manages it EMPTY before any window/tray exists; the async boot task fills
/// it exactly once when the sidecar handshake completes. Why: booting the
/// sidecar takes seconds (worst case the 15 s handshake timeout), and
/// blocking setup on it would freeze the app UI-less — no tray, no hotkey,
/// indistinguishable from a failed launch — on every slow boot. With the
/// slot, the tray and hotkey exist immediately and any intent that arrives
/// during the boot window is dropped with a log line instead of freezing (or
/// crashing on unmanaged state). If the sidecar fails to boot the slot stays
/// empty forever — the error face (see `boot_failed`) tells the user why.
///
/// Plain English: a labelled empty box put on the shelf the moment the app
/// starts. The brain is assembled in a back room and placed into the box
/// when ready; until then anyone reaching for the brain finds the box empty
/// and simply notes it in the log instead of waiting at the shelf.
pub struct BridgeSlot {
    bridge: Mutex<Option<Arc<SidecarBridge>>>,
    booting: AtomicBool,
}

impl BridgeSlot {
    /// The empty slot; setup() manages it as tauri State.
    fn new() -> Self {
        BridgeSlot {
            bridge: Mutex::new(None),
            booting: AtomicBool::new(true),
        }
    }

    /// Install the one currently-owned bridge. Replacement is used only by
    /// the explicit recovery command after the previous bridge is stopped.
    fn fill(&self, bridge: Arc<SidecarBridge>) {
        *self.bridge.lock().unwrap() = Some(bridge);
    }

    fn take(&self) -> Option<Arc<SidecarBridge>> {
        self.bridge.lock().unwrap().take()
    }

    /// The bridge, or `None` while boot is still running (or after it failed).
    fn get(&self, what: &str) -> Option<Arc<SidecarBridge>> {
        let bridge = self.bridge.lock().unwrap().clone();
        if bridge.is_none() {
            eprintln!("[bridge] {what} ignored: sidecar still booting (or failed to start)");
        }
        bridge
    }

    fn begin_restart(&self) -> bool {
        self.booting
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    fn boot_finished(&self) {
        self.booting.store(false, Ordering::Release);
    }
}

// --- initial-state pull -----------------------------------------------------------

/// Last snapshot + last error the host broadcast, kept so a webview that
/// mounts AFTER a broadcast can still pull the current picture. Why: tauri
/// never replays events, and a fast sidecar boot FAILURE fires its `error` +
/// `state:changed` within milliseconds — before the overlay's React listeners
/// register. Without a pull the pill would sit as a blank frosted rectangle
/// with the real error lost forever. Every window calls `get_state` on mount.
///
/// Plain English: a small notebook holding "what the app last told the
/// windows". A window that opened too late to hear the announcement reads the
/// notebook instead, so a boot error is never invisible.
#[derive(Default)]
pub struct AppStatus {
    /// The last state the host broadcast (starts at Idle).
    snapshot: Mutex<Option<AppState>>,
    /// The last error broadcast, if the app is currently in an error the user
    /// still needs to see (cleared when dismissed / when a session recovers).
    error: Mutex<Option<ErrorEvent>>,
}

/// What `get_state` returns: the current board plus any sticky error, so a
/// late-mounting webview can paint the exact picture it missed.
#[derive(Serialize, Clone)]
struct InitialState {
    /// Current FSM snapshot, or `None` if nothing has been broadcast yet.
    state: Option<AppState>,
    /// Sticky error to show (boot failure / fatal), or `None`.
    error: Option<ErrorEvent>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ServiceHealth {
    service: &'static str,
    state: &'static str,
    message: String,
    retryable: bool,
}

fn emit_service_health(app: &AppHandle, health: ServiceHealth) {
    if let Err(error) = app.emit("service:health", health) {
        eprintln!("[health] failed to emit service health: {error}");
    }
}

/// Start the internal runtime with a bounded retry cycle.
///
/// Runtime startup is not a user workflow. The first failures are logged and
/// recovered silently. Only an exhausted cycle becomes an end-user Exec
/// recovery state, which prevents transient boot/restart races from becoming
/// alarming, technical UI.
fn spawn_core_service(app: AppHandle, slot: Arc<BridgeSlot>) {
    tauri::async_runtime::spawn(async move {
        for attempt in 1..=CORE_START_ATTEMPTS {
            match SidecarBridge::spawn(app.clone()).await {
                Ok(bridge) => {
                    let info = bridge.ready_info();
                    eprintln!(
                        "[boot] TS core ready: session={} brain={} model={} voice_ok={} engine_ok={}",
                        info.session_id, info.brain, info.model, info.voice_ok, info.engine_ok
                    );
                    let bridge = Arc::new(bridge);
                    slot.fill(bridge.clone());
                    slot.boot_finished();
                    emit_service_health(
                        &app,
                        ServiceHealth {
                            service: "core",
                            state: "healthy",
                            message: "Exec is ready.".into(),
                            retryable: false,
                        },
                    );
                    emit_service_health(
                        &app,
                        ServiceHealth {
                            service: "audio",
                            state: if info.engine_ok {
                                "healthy"
                            } else {
                                "unavailable"
                            },
                            message: if info.engine_ok {
                                "Voice is ready."
                            } else {
                                "Voice is unavailable; you can continue using text."
                            }
                            .into(),
                            retryable: !info.engine_ok,
                        },
                    );
                    if let Some(auth) = app.try_state::<Arc<auth::AuthService>>() {
                        if let Ok((token, expires_at, generation)) = auth.ensure(120).await {
                            bridge.update_auth(token, expires_at, generation);
                        }
                    }
                    spawn_state_pump(app, &bridge);
                    return;
                }
                Err(error) if attempt < CORE_START_ATTEMPTS => {
                    eprintln!("[boot] runtime start attempt {attempt}/{CORE_START_ATTEMPTS} failed: {error}");
                    tokio::time::sleep(CORE_RETRY_BACKOFF[(attempt - 1) as usize]).await;
                }
                Err(error) => {
                    eprintln!("[boot] runtime recovery exhausted after {CORE_START_ATTEMPTS} attempts: {error}");
                    slot.boot_finished();
                    emit_service_health(
                        &app,
                        ServiceHealth {
                            service: "core",
                            state: "unavailable",
                            message: "Exec couldn’t start.".into(),
                            retryable: true,
                        },
                    );
                    boot_failed(&app, &error);
                    return;
                }
            }
        }
    });
}

/// A bridge reader reports this internal event when a ready child dies.
/// Claiming the slot makes concurrent fatal/EOF/watchdog notifications collapse
/// into one recovery cycle.
fn recover_core_service(app: AppHandle, slot: Arc<BridgeSlot>) {
    if !slot.begin_restart() {
        return;
    }
    emit_service_health(
        &app,
        ServiceHealth {
            service: "core",
            state: "recovering",
            message: "Exec is recovering.".into(),
            retryable: false,
        },
    );
    tauri::async_runtime::spawn(async move {
        if let Some(bridge) = slot.take() {
            let _ = tauri::async_runtime::spawn_blocking(move || bridge.shutdown()).await;
        }
        spawn_core_service(app, slot);
    });
}

// --- entry point ----------------------------------------------------------------

fn main() {
    tauri::Builder::default()
        // Autostart via launch agent; actual enable/disable is a console setting later.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .menu(build_app_menu)
        .on_menu_event(handle_app_menu_event)
        .invoke_handler(tauri::generate_handler![
            wake,
            send,
            cancel,
            lock_handsfree,
            end_session,
            background_current,
            approve,
            snooze,
            open_exec_console,
            expand_session,
            collapse_to_pill,
            open_core_session,
            focus_core_session,
            close_core_session,
            release_core_voice,
            send_text,
            set_model_profile,
            resize_for,
            complete_onboarding,
            open_permission,
            open_external_url,
            get_state,
            get_service_health,
            restart_core_service,
            restart_exec,
            quit_exec,
            operation::cancel_operation,
            operation::get_operation,
            memory_search,
            memory_get,
            memory_list,
            memory_create,
            memory_update,
            memory_delete,
            memory_pin,
            memory_forget,
            memory_get_stats,
            auth::get_auth_state,
            auth::retry_keychain_access,
            auth::start_google_auth,
            auth::logout,
            auth::fetch_me,
            store::load_workspace,
            store::list_conversations,
            store::load_conversation,
            store::delete_repository,
            store::delete_conversation,
            workspace_paths::get_repository_defaults,
            fs::pick_folder,
            fs::read_dir,
            fs::get_file_metadata,
            fs::read_file,
            fs::read_file_range,
            fs::search_large_file,
            fs::write_file,
            fs::reveal_path,
            fs::open_path_external,
            git::git_status,
            git::git_review_status,
            git::git_file_head,
            git::git_file_base,
            repository_operations::start_clone,
            repository_operations::start_register_repository,
            repository_operations::check_scaffold_requirements,
            repository_operations::start_install_scaffold_requirement,
            repository_operations::start_scaffold,
            repository_operations::start_create_worktree,
            repository_operations::start_archive_worktree,
            pty::pty_create,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_close
        ])
        .on_window_event(handle_window_event)
        .setup(setup_app)
        // build+run (instead of the one-shot run) so the exit event is
        // observable: the sidecar child MUST be stopped and reaped on quit or
        // a headless node process outlives the app.
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                // Long operations never survive their owning desktop process.
                // Flip every cancellation token first so any operation task that
                // still gets scheduled records a terminal `cancelled` and skips
                // further phases.
                if let Some(operations) = app_handle.try_state::<operation::OperationManager>() {
                    if let Err(error) = operations.request_cancel_all() {
                        eprintln!("[operation] exit cancellation failed: {}", error.code);
                    }
                }
                // Tokens alone are not sufficient: this closure runs on the event
                // loop while the async runtime is winding down, so an operation
                // task may never observe its token, and supervised children live
                // in their OWN process groups precisely so they do not die with
                // ours. Terminate the registered groups synchronously and
                // bounded, or a `git clone`/scaffold subtree is reparented to
                // launchd and keeps running after Exec quits.
                let terminated = operation::process::ChildProcessRegistry::global()
                    .terminate_all(operation::policy::EXIT_TEARDOWN_GRACE);
                if terminated > 0 {
                    eprintln!(
                        "[operation] terminated {terminated} owned process group(s) during exit"
                    );
                }
                if let Some(ptys) = app_handle.try_state::<Arc<pty::PtyManager>>() {
                    ptys.close_all();
                }
                // Quit while the brain is still booting leaves the slot empty;
                // the sidecar child (if one was spawned) still dies promptly on
                // its own via stdin EOF when our pipes close with the process.
                if let Some(slot) = app_handle.try_state::<Arc<BridgeSlot>>() {
                    if let Some(bridge) = slot.get("exit shutdown") {
                        // Blocks ≤2 s (bridge shutdown grace) — exit path only.
                        bridge.shutdown();
                    }
                }
            }
        });
}

// --- boot wiring (runs once, before the event loop) -----------------------------

/// Build every long-lived object and connect the seams. Order matters and is
/// commented inline; anything that can fail loudly should fail here, at boot,
/// not mid-conversation.
fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let deep_link_handle = app.handle().clone();
    app.deep_link()
        .on_open_url(move |event| handle_opened_urls(&deep_link_handle, event.urls()));

    // Start as accessory only for the short setup interval before the real
    // desktop window (Exec Console/onboarding) is shown. Showing that window switches
    // the app back to Regular so the Dock icon and native menu appear.
    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Accessory);

    // 1. The bridge SLOT — managed empty, filled by the boot task in step 6.
    //    Every intent surface (tray, hotkey, the 13 webview commands, window
    //    events) reaches the brain through it and drops intents (with a log)
    //    while boot is still running. Blocking setup on the boot itself would
    //    freeze the app UI-less — no tray, no hotkey — for up to the 15 s
    //    sidecar handshake timeout on a slow launch.
    let slot = Arc::new(BridgeSlot::new());
    app.manage(slot.clone());

    // 1b. The initial-state notebook: a webview that mounts after a broadcast
    //     pulls the current picture from here (get_state). Managed before the
    //     boot task so a fast boot FAILURE has somewhere to record its error.
    let status = Arc::new(AppStatus::default());
    app.manage(status.clone());

    // PTY manager: one map of live shell processes for the console terminal strip.
    app.manage(pty::PtyManager::new());

    // Long user-owned repository operations live only for this desktop process.
    // The manager is intentionally in-memory: closing an operation cancels it,
    // and app exit never leaves resumable/background work behind.
    app.manage(operation::OperationManager::default());

    // Rust owns the local workspace database. Open and migrate it before auth
    // restoration so the authenticated cloud user can be mirrored immediately.
    let database_path = app.path().app_data_dir()?.join("exec.db");
    let workspace_store = Arc::new(store::Store::open(&database_path)?);
    app.manage(workspace_store);

    // Native account authority: refresh credentials stay in the OS keychain;
    // only safe AuthView values are emitted to webviews.
    let api_base = option_env!("EXEC_API_BASE_URL")
        .unwrap_or("http://localhost:8080")
        .to_string();
    let device_id = auth::load_or_create_device_id(app.handle());
    let auth_service = auth::AuthService::new(app.handle().clone(), api_base, device_id);
    app.manage(auth_service.clone());
    start_dev_auth_callback_listener(app.handle().clone())?;
    let initial_auth_urls = app.deep_link().get_current()?;
    let auth_route_handle = app.handle().clone();
    app.listen("auth:changed", move |event| {
        let signed_in = event.payload().contains("\"phase\":\"signed_in\"");
        let signed_out = event.payload().contains("\"phase\":\"signed_out\"");
        let onboarded = onboarding_marker_exists(&auth_route_handle);

        // Native auth owns returning-user routing. A successful retry must not
        // rely on a WebView event arriving after the auth window mounted.
        if signed_in && onboarded {
            show_exec_console_window(&auth_route_handle, Some("home".to_string()), true);
            if let Some(auth_window) = auth_route_handle.get_webview_window("auth") {
                let _ = auth_window.hide();
            }
            return;
        }

        if !signed_out || !onboarded {
            return;
        }

        // Manual logout stays in the window where it was requested. The Exec Console
        // owns its signed-out React surface, so opening the dedicated auth
        // window here would leave two competing screens visible.
        if event.payload().contains("\"reason\":\"manual\"") {
            if let Some(auth_window) = auth_route_handle.get_webview_window("auth") {
                let _ = auth_window.hide();
            }
            if let Some(console) = auth_route_handle.get_webview_window("console") {
                foreground_app_for_window(&auth_route_handle);
                let _ = console.show();
                let _ = console.set_focus();
            }
            return;
        }

        show_auth_window(&auth_route_handle);
    });

    // 2. Peripheral vision: frontmost-app watcher. Keeping a receiver clone
    //    inside the hotkey closure (below) is what keeps the watcher alive.
    let focus_rx = context::spawn_focused_app_watcher(app.handle().clone());

    // 3. Overlay window: frosted material + NSPanel stub, then park the
    //    hidden pill at its dormant spot so the first show never jumps.
    let overlay_win = app
        .get_webview_window("overlay")
        .expect("overlay window missing from tauri.conf.json");
    overlay::setup_overlay_window(&overlay_win);
    overlay::position_overlay(&overlay_win, "dormant");

    // 4. Tray status item (report §5.2). Before the brain: the tray is the
    //    app's only permanent presence and must appear instantly.
    build_tray(app, slot.clone())?;

    // 5. Voice keys. Right Option is physical push-to-talk; right Option +
    //    right Command enters hands-free; Escape ends either mode.
    let tracker: Arc<Mutex<VoiceKeyTracker>> = Arc::default();
    spawn_voice_key_source(app.handle().clone(), slot.clone(), tracker, focus_rx);

    // 6. The brain: the TS core sidecar, the ONLY brain this app has. Booted
    //    on a background task so a slow/wedged sidecar handshake never blocks
    //    the tray/hotkey above. No audio engine is built host-side: the TS
    //    core's execd owns the microphone, and the bridge's reader thread
    //    emits `audio:level` itself from the sidecar's `level` lines. The
    //    state pump attaches here too — before the brain exists there is no
    //    state to mirror. If spawn/handshake fails the app STILL boots:
    //    `boot_failed` puts the pill on its error face with the exact reason
    //    (the slot stays empty, so later intents are dropped with a log).
    // The bridge reports a ready-runtime failure internally. This composition
    // root owns the bounded recovery cycle so transient runtime failures never
    // become user-visible technical errors.
    let recovery_app = app.handle().clone();
    let recovery_slot = slot.clone();
    app.listen("exec:core-runtime-failed", move |_| {
        recover_core_service(recovery_app.clone(), recovery_slot.clone());
    });
    spawn_core_service(app.handle().clone(), slot.clone());
    listen_for_toasts(app);

    // 7. First run gets onboarding. After setup, normal launches show the Exec Console
    //    as the desktop app window; the pill remains a separate voice surface
    //    and appears only when summoned.
    let onboarding_shown = show_onboarding_on_first_run(app.handle());
    let route_handle = app.handle().clone();
    let route_auth = auth_service.clone();
    tauri::async_runtime::spawn(async move {
        route_auth.restore().await;
        if let Some(urls) = initial_auth_urls {
            handle_opened_urls(&route_handle, urls);
        }
        if !onboarding_shown {
            if route_auth.is_signed_in() {
                show_exec_console_window(&route_handle, Some("live".to_string()), true);
            } else {
                show_auth_window(&route_handle);
            }
        }
        route_auth.maintain().await;
    });

    Ok(())
}

// --- native app menu -------------------------------------------------------------

/// Native menu bar for Exec Console/onboarding. Startup still uses Accessory mode, so
/// this menu appears only when the app has a regular foreground window.
fn build_app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let open_exec_console_file =
        MenuItemBuilder::with_id("app_open_exec_console_file", "Open Exec Console…")
            .accelerator("CmdOrCtrl+,")
            .build(app)?;
    let open_exec_console_view =
        MenuItemBuilder::with_id("app_open_exec_console_view", "Open Exec Console").build(app)?;
    let welcome = MenuItemBuilder::with_id("app_onboarding", "Welcome Tour…")
        .accelerator("CmdOrCtrl+Shift+?")
        .build(app)?;
    let reload = MenuItemBuilder::with_id("app_reload", "Reload")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let devtools = MenuItemBuilder::with_id("app_devtools", "Developer Tools")
        .accelerator("Alt+CmdOrCtrl+I")
        .build(app)?;

    let app_menu = SubmenuBuilder::new(app, "Exec")
        .about(None)
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit_with_text("Quit Exec")
        .build()?;
    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&open_exec_console_file)
        .item(&welcome)
        .separator()
        .close_window()
        .build()?;
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&open_exec_console_view)
        .separator()
        .item(&reload)
        .item(&devtools)
        .build()?;
    let window_menu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .fullscreen()
        .separator()
        .close_window()
        .build()?;

    MenuBuilder::new(app)
        .item(&app_menu)
        .item(&file_menu)
        .item(&edit_menu)
        .item(&view_menu)
        .item(&window_menu)
        .build()
}

fn handle_app_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    match event.id().as_ref() {
        "app_open_exec_console_file" | "app_open_exec_console_view" => {
            show_exec_console_then_collapse_pill(app)
        }
        "app_onboarding" => {
            show_onboarding_window(app);
        }
        "app_reload" => {
            if let Some(win) = active_regular_window(app) {
                let _ = win.reload();
            }
        }
        "app_devtools" =>
        {
            #[cfg(debug_assertions)]
            if let Some(win) = active_regular_window(app) {
                if win.is_devtools_open() {
                    win.close_devtools();
                } else {
                    win.open_devtools();
                }
            }
        }
        _ => {}
    }
}

fn active_regular_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    ["console", "onboarding", "auth"]
        .iter()
        .filter_map(|label| app.get_webview_window(label))
        .find(|win| win.is_visible().unwrap_or(false))
}

#[cfg(target_os = "macos")]
fn foreground_app_for_window(app: &AppHandle) {
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    let _ = app.show();
}

#[cfg(not(target_os = "macos"))]
fn foreground_app_for_window(_app: &AppHandle) {}

#[cfg(target_os = "macos")]
fn sync_activation_policy(app: &AppHandle) {
    let regular_window_visible = ["console", "onboarding", "auth"]
        .iter()
        .filter_map(|label| app.get_webview_window(label))
        .any(|win| win.is_visible().unwrap_or(false));
    let policy = if regular_window_visible {
        tauri::ActivationPolicy::Regular
    } else {
        tauri::ActivationPolicy::Accessory
    };
    let _ = app.set_activation_policy(policy);
}

#[cfg(not(target_os = "macos"))]
fn sync_activation_policy(_app: &AppHandle) {}

/// Sidecar spawn/handshake failed — the app must STILL boot, just brainless.
/// Three things, in order: log the exact cause with fix guidance (stderr is
/// the support channel), tell every webview via a stable safe `error` event,
/// and put the board on `SessionState::Error` so
/// the pill shows its error face (S8) instead of sitting silently idle. The
/// slot stays empty forever after this — no panic, no fake Idle.
fn boot_failed(app: &AppHandle, cause: &str) {
    eprintln!("[boot] sidecar failed to start: {cause}");
    eprintln!(
        "[boot] fix guidance: is node installed? does <voxroot>/packages/core/node_modules/.bin/tsx exist? \
         (run `make install` at the exec repo root; set EXEC_TS_ROOT if the app can't find it)"
    );
    let error = ErrorEvent {
        kind: "sidecar_boot".to_string(),
        message: "Exec couldn’t start. Restart Exec to continue.".into(),
        fix_deeplink: None,
        transient: false, // needs the user (install node / npm install)
    };
    let snap = AppState {
        state: SessionState::Error,
        mode: None,
        session_id: None,
    };
    // Record BEFORE emitting: this failure fires within milliseconds of setup,
    // often before the overlay webview has registered its listeners. Tauri
    // never replays events, so the picture MUST be pullable via get_state or
    // the pill renders a blank frosted rectangle with the error lost forever.
    if let Some(status) = app.try_state::<Arc<AppStatus>>() {
        *status.snapshot.lock().unwrap() = Some(snap.clone());
        *status.error.lock().unwrap() = Some(error.clone());
    }
    ipc::emit_all(app, ipc::EV_ERROR, error);
    // With no bridge there is no watch channel, so the state pump never
    // starts; broadcast the Error snapshot and pose the overlay by hand —
    // the exact two things the pump would have done.
    ipc::emit_all(app, ipc::EV_STATE_CHANGED, snap.clone());
    apply_overlay_for_state(app, &snap);
}

/// Show the onboarding window once per install. The marker is written only by
/// `complete_onboarding`; attempting to show the wizard must not count as
/// completion, or an interrupted first launch leaves the app background-only
/// forever.
fn onboarding_marker_exists(app: &AppHandle) -> bool {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("onboarded").exists())
        .unwrap_or(false)
}

fn show_onboarding_on_first_run(app: &AppHandle) -> bool {
    if onboarding_marker_exists(app) {
        return false;
    }
    show_onboarding_window(app)
}

fn show_auth_window(app: &AppHandle) -> bool {
    let Some(win) = app.get_webview_window("auth") else {
        eprintln!("[auth] returning-user window missing");
        return false;
    };
    foreground_app_for_window(app);
    let _ = win.show();
    let _ = win.set_focus();
    true
}

fn show_onboarding_window(app: &AppHandle) -> bool {
    let Some(win) = app.get_webview_window("onboarding") else {
        eprintln!("[main] onboarding window missing; cannot show");
        return false;
    };
    foreground_app_for_window(app);
    let _ = win.show();
    let _ = win.set_focus();
    true
}

/// Consume only the fixed one-time Exec login-code deep link. Provider codes,
/// state, PKCE material, and tokens are never forwarded into a webview.
const DEV_AUTH_CALLBACK_URL: &str = "http://127.0.0.1:47821/auth/complete";

/// Receive the final one-time login code during `tauri dev` on macOS. A dev
/// build is a raw executable rather than an installed app bundle, so macOS
/// LaunchServices cannot route the production `exec://` scheme to it. Binding
/// only the fixed loopback address preserves native credential ownership and
/// keeps every OAuth/provider secret out of the webview.
fn start_dev_auth_callback_listener(app: AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if !cfg!(debug_assertions)
        || std::env::var("EXEC_APP_AUTH_CALLBACK_URL").as_deref() != Ok(DEV_AUTH_CALLBACK_URL)
    {
        return Ok(());
    }

    let listener = std::net::TcpListener::bind("127.0.0.1:47821")?;
    listener.set_nonblocking(true)?;

    // `setup` runs on Tauri's main thread, outside Tokio's reactor. Convert the
    // already-bound std listener only after entering Tauri's async runtime.
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
            eprintln!("[auth] could not initialize development callback listener");
            return;
        };
        eprintln!("[auth] development callback listening on 127.0.0.1:47821");
        loop {
            let Ok((mut stream, _peer)) = listener.accept().await else {
                continue;
            };
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};

                let mut request = [0_u8; 8192];
                let read = stream.read(&mut request).await.unwrap_or(0);
                let first_line = std::str::from_utf8(&request[..read])
                    .ok()
                    .and_then(|request| request.lines().next());
                let target = first_line.and_then(|line| {
                    let mut parts = line.split_whitespace();
                    match (parts.next(), parts.next(), parts.next()) {
                        (Some("GET"), Some(target), Some(_)) => Some(target),
                        _ => None,
                    }
                });
                let callback = target.and_then(dev_auth_callback_url);

                let (status, body) = if let Some(callback) = callback {
                    handle_opened_urls(&app, vec![callback]);
                    (
                        "200 OK",
                        "<!doctype html><meta charset=utf-8><title>Signed in to Exec</title><style>body{font:16px system-ui;margin:0;display:grid;place-items:center;height:100vh;background:#faf8f4;color:#1b1917}main{text-align:center}p{color:#666}</style><main><h1>Signed in to Exec</h1><p>You can close this window and return to the app.</p></main><script>window.close()</script>",
                    )
                } else {
                    (
                        "400 Bad Request",
                        "<!doctype html><meta charset=utf-8><title>Invalid sign-in callback</title><p>This sign-in callback is invalid.</p>",
                    )
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
                let _ = stream.shutdown().await;
            });
        }
    });
    Ok(())
}

fn dev_auth_callback_url(target: &str) -> Option<tauri::Url> {
    if !target.starts_with('/') {
        return None;
    }
    let incoming = tauri::Url::parse(&format!("http://127.0.0.1:47821{target}")).ok()?;
    if incoming.path() != "/auth/complete" || incoming.fragment().is_some() {
        return None;
    }
    let mut callback = tauri::Url::parse("exec://auth/complete").ok()?;
    callback.set_query(incoming.query());
    auth::completion_code(&callback).ok()?;
    Some(callback)
}

#[cfg(test)]
mod dev_auth_callback_tests {
    use super::dev_auth_callback_url;

    #[test]
    fn accepts_only_the_fixed_loopback_request_target() {
        assert_eq!(
            dev_auth_callback_url("/auth/complete?code=one-time-code")
                .as_ref()
                .map(tauri::Url::as_str),
            Some("exec://auth/complete?code=one-time-code")
        );
        for invalid in [
            "/wrong?code=x",
            "/auth/complete",
            "/auth/complete?code=x&code=y",
            "https://attacker.example/auth/complete?code=x",
        ] {
            assert!(
                dev_auth_callback_url(invalid).is_none(),
                "accepted {invalid}"
            );
        }
    }
}

fn handle_opened_urls(app: &AppHandle, urls: Vec<tauri::Url>) {
    for url in urls {
        let Some(service) = app.try_state::<Arc<auth::AuthService>>() else {
            continue;
        };
        let service = service.inner().clone();
        let code = match auth::completion_code(&url) {
            Ok(Some(code)) => code,
            Ok(None) => {
                eprintln!("[auth] provider sign-in did not complete");
                service.fail_sign_in();
                continue;
            }
            Err(_) => {
                eprintln!("[auth] rejected malformed completion link");
                continue;
            }
        };
        let exchange_app = app.clone();
        tauri::async_runtime::spawn(async move {
            if service.exchange(&code).await.is_err() {
                eprintln!("[auth] login-code exchange failed");
            } else {
                eprintln!("[auth] login-code exchange completed");
                // Returning-login navigation is native-owned so a delayed or
                // missed webview event cannot strand a successfully signed-in
                // user on the auth screen. First-run onboarding stays visible
                // and advances through its normal safe-state subscription.
                if onboarding_marker_exists(&exchange_app) {
                    show_exec_console_window(&exchange_app, Some("live".to_string()), true);
                    if let Some(auth_window) = exchange_app.get_webview_window("auth") {
                        let _ = auth_window.hide();
                    }
                }
            }
        });
        // If authentication was started from the already-visible Exec Console (for
        // example immediately after manual logout), keep the callback there.
        // Showing `auth` as well would create a duplicate login window.
        let console_is_visible = app
            .get_webview_window("console")
            .and_then(|window| window.is_visible().ok())
            .unwrap_or(false);
        let target = if !onboarding_marker_exists(app) {
            "onboarding"
        } else if console_is_visible {
            "console"
        } else {
            "auth"
        };
        if let Some(win) = app.get_webview_window(target) {
            foreground_app_for_window(app);
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

// --- tray (report §5.2) ----------------------------------------------------------

/// Status-bar item: the app's only permanent visible presence. Every entry is
/// a thin jump into the [`SidecarBridge`] (resolved through the [`BridgeSlot`]
/// so the tray can exist before the brain finished booting) or a window op —
/// no logic lives in menus.
fn build_tray(app: &tauri::App, slot: Arc<BridgeSlot>) -> tauri::Result<()> {
    let wake_item = MenuItemBuilder::with_id("wake", "Start voice").build(app)?;
    let handsfree_item = MenuItemBuilder::with_id("handsfree", "Start hands-free").build(app)?;
    let snooze_menu = SubmenuBuilder::new(app, "Snooze")
        .text("snooze_15", "For 15 minutes")
        .text("snooze_60", "For 1 hour")
        .text("snooze_today", "For the rest of today")
        .build()?;
    let open_exec_console_item =
        MenuItemBuilder::with_id("open_exec_console", "Open Exec Console…")
            .accelerator("CmdOrCtrl+,")
            .build(app)?;
    // Re-entry to the first-run wizard (it auto-shows once per install; this
    // is the only way back to the permission ladder / hotkey tutorial after).
    let onboarding_item = MenuItemBuilder::with_id("onboarding", "Welcome tour…").build(app)?;
    // Permission health deliberately has NO tray entry: the only honest
    // snapshot lives on the perms:changed stream (context/focused_app.rs),
    // rendered in the console PermsPage and the onboarding permission ladder.
    // A tray submenu would need that same live feed wired in; hardcoded
    // rows here previously claimed ✓ regardless of the real TCC state.
    let menu = MenuBuilder::new(app)
        .item(&wake_item)
        .item(&handsfree_item)
        .separator()
        .item(&snooze_menu)
        .item(&open_exec_console_item)
        .item(&onboarding_item)
        .separator()
        .item(&PredefinedMenuItem::quit(app, Some("Quit Exec"))?)
        .build()?;

    let mut tray = TrayIconBuilder::with_id("exec-tray")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .tooltip("Exec - voice agent")
        .on_menu_event(move |app, event| {
            // Session items resolve the brain per-click: an empty slot (still
            // booting) drops the click with a log instead of blocking. Window
            // items (open_exec_console, onboarding) never need the brain at all.
            let s = |what: &str| slot.get(what);
            match event.id().as_ref() {
                // A menu click can't be held, so tray Start voice uses the
                // legacy toggle path: click once to open capture, again to send.
                "wake" => {
                    if let Some(s) = s("tray wake") {
                        tauri::async_runtime::spawn(async move { s.wake_tap().await });
                    }
                }
                "handsfree" => {
                    if let Some(s) = s("tray handsfree") {
                        tauri::async_runtime::spawn(async move { s.lock_handsfree().await });
                    }
                }
                "snooze_15" => {
                    if let Some(s) = s("tray snooze_15") {
                        tauri::async_runtime::spawn(async move { s.snooze(15).await });
                    }
                }
                "snooze_60" => {
                    if let Some(s) = s("tray snooze_60") {
                        tauri::async_runtime::spawn(async move { s.snooze(60).await });
                    }
                }
                "snooze_today" => {
                    if let Some(s) = s("tray snooze_today") {
                        tauri::async_runtime::spawn(
                            async move { s.snooze(SNOOZE_TODAY_MINS).await },
                        );
                    }
                }
                "open_exec_console" => show_exec_console_then_collapse_pill(app),
                "onboarding" => {
                    show_onboarding_window(app);
                }
                // "quit" is handled by the predefined item. Anything else is
                // a menu id we forgot to wire.
                other => eprintln!("[tray] unhandled menu id '{other}'"),
            }
        });
    // Use the configured app icon when Tauri has one; fall back to a text
    // status item so the tray is never invisible during development.
    tray = match app.default_window_icon() {
        Some(icon) => tray.icon(icon.clone()),
        None => tray.title("Exec"),
    };
    tray.build(app)?;
    Ok(())
}

// --- voice-key ceremony ----------------------------------------------------------

#[derive(Default)]
struct VoiceKeyTracker {
    /// True only when the current right Option press opened push-to-talk.
    ptt_active: bool,
}

/// Wire physical voice keys into deterministic commands:
/// right Option down/up = push-to-talk start/stop, right Option + right Command
/// = hands-free, Escape = end/cancel.
fn spawn_voice_key_source(
    app: AppHandle,
    slot: Arc<BridgeSlot>,
    tracker: Arc<Mutex<VoiceKeyTracker>>,
    focus_rx: watch::Receiver<Option<FocusedApp>>,
) {
    let ptt_down = {
        let app = app.clone();
        let slot = slot.clone();
        let tracker = tracker.clone();
        let focus_rx = focus_rx.clone();
        move || {
            eprintln!("[hotkey] ptt down");
            if let Some(session) = slot.get("right Option") {
                on_ptt_down(&app, &session, &tracker, &focus_rx);
            }
        }
    };
    let ptt_up = {
        let slot = slot.clone();
        let tracker = tracker.clone();
        move || {
            eprintln!("[hotkey] ptt up");
            if let Some(session) = slot.get("right Option release") {
                on_ptt_up(&session, &tracker);
            }
        }
    };
    let handsfree = {
        let app = app.clone();
        let slot = slot.clone();
        let tracker = tracker.clone();
        let focus_rx = focus_rx.clone();
        move || {
            eprintln!("[hotkey] handsfree start");
            if let Some(session) = slot.get("right Option + right Command") {
                on_handsfree_start(&app, &session, &tracker, &focus_rx);
            }
        }
    };
    let escape = move || {
        eprintln!("[hotkey] escape end");
        if let Some(session) = slot.get("escape") {
            {
                let mut t = tracker.lock().unwrap();
                t.ptt_active = false;
            }
            let s = session.clone();
            tauri::async_runtime::spawn(async move { s.end_session().await });
        }
    };
    // Per-key held-state → the UI, but ONLY while onboarding is up: the wizard
    // lights each keycap as it's pressed (one by one). Off-onboarding this is a
    // no-op so normal use never pays for a global keypress event.
    let keys = {
        let app = app.clone();
        move |right_option: bool, right_command: bool| {
            if onboarding_is_visible(&app) {
                ipc::emit_all(
                    &app,
                    ipc::EV_VOICEKEYS_CHANGED,
                    ipc::VoiceKeys {
                        right_option,
                        right_command,
                    },
                );
            }
        }
    };
    hotkey::spawn_fn_key_listener(ptt_down, ptt_up, handsfree, escape, keys);
}

fn on_ptt_down(
    app: &AppHandle,
    session: &Arc<SidecarBridge>,
    tracker: &Arc<Mutex<VoiceKeyTracker>>,
    focus_rx: &watch::Receiver<Option<FocusedApp>>,
) {
    if context::is_sensitive_context(&focus_rx.borrow()) {
        eprintln!("[hotkey] ptt suppressed: sensitive app in focus");
        return;
    }
    {
        let mut t = tracker.lock().unwrap();
        if t.ptt_active {
            return;
        }
        t.ptt_active = true;
    }
    show_pill_for_voice(app, "ptt_capture", "ptt_down");
    // Onboarding teaches the gesture only: capture + FSM still run (waveform,
    // state edges), but the agent turn is suppressed so it never speaks/acts.
    // Set per-gesture (true in the wizard, false everywhere else); the write is
    // ordered before ptt_start on the one NDJSON channel, so no race.
    let practice = onboarding_is_visible(app);
    let s = session.clone();
    tauri::async_runtime::spawn(async move {
        s.set_practice(practice).await;
        s.ptt_start().await;
    });
}

fn on_ptt_up(session: &Arc<SidecarBridge>, tracker: &Arc<Mutex<VoiceKeyTracker>>) {
    let should_stop = {
        let mut t = tracker.lock().unwrap();
        let active = t.ptt_active;
        t.ptt_active = false;
        active
    };
    if should_stop {
        let s = session.clone();
        tauri::async_runtime::spawn(async move { s.ptt_stop().await });
    }
}

fn on_handsfree_start(
    app: &AppHandle,
    session: &Arc<SidecarBridge>,
    tracker: &Arc<Mutex<VoiceKeyTracker>>,
    focus_rx: &watch::Receiver<Option<FocusedApp>>,
) {
    if context::is_sensitive_context(&focus_rx.borrow()) {
        eprintln!("[hotkey] handsfree suppressed: sensitive app in focus");
        return;
    }
    {
        let mut t = tracker.lock().unwrap();
        t.ptt_active = false;
    }
    show_pill_for_voice(app, "handsfree_locked", "handsfree_start");
    // Same as PTT: suppress the agent turn while onboarding is up, so the
    // hands-free tutorial can show the lock engage without the agent going live.
    let practice = onboarding_is_visible(app);
    let s = session.clone();
    tauri::async_runtime::spawn(async move {
        s.set_practice(practice).await;
        s.lock_handsfree().await;
    });
}

// --- background pumps -------------------------------------------------------------

/// Mirror the FSM board into window management: hide the pill at rest, show
/// and reshape it for every live state. Window ops ONLY — the sidecar bridge
/// is the single emitter of `state:changed`; emitting it here too would
/// double-fire every transition in the UI.
fn spawn_state_pump(app: AppHandle, session: &Arc<SidecarBridge>) {
    let mut rx = session.state_rx();
    tauri::async_runtime::spawn(async move {
        loop {
            let snap = rx.borrow_and_update().clone();
            // Keep the initial-state notebook current so a late-mounting webview
            // (or a console opened mid-session) pulls the true board via get_state.
            // A live non-error snapshot also clears any stale sticky error.
            if let Some(status) = app.try_state::<Arc<AppStatus>>() {
                *status.snapshot.lock().unwrap() = Some(snap.clone());
                if snap.state != SessionState::Error {
                    *status.error.lock().unwrap() = None;
                }
            }
            apply_overlay_for_state(&app, &snap);
            // Err = the bridge dropped, which only happens at shutdown.
            if rx.changed().await.is_err() {
                break;
            }
        }
    });
}

// No level pump here: mic loudness (`audio:level`) is emitted by the bridge's
// reader thread straight from the sidecar's `level` lines — the TS core's
// execd owns the microphone and the host never opens a capture stream.

/// Show the toast window for [`TOAST_SECS`] whenever a background task
/// reports in (`task:updated`). The toast webview renders the payload itself
/// (it receives the same broadcast); this only manages the window. A newer
/// toast restarts the clock: only the latest timer is allowed to hide.
fn listen_for_toasts(app: &tauri::App) {
    let generation = Arc::new(AtomicU64::new(0));
    let handle = app.handle().clone();
    app.listen_any(ipc::EV_TASK_UPDATED, move |event| {
        if !should_show_task_toast(event.payload()) {
            return;
        }
        let my_gen = generation.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some(toast) = handle.get_webview_window("toast") {
            position_toast(&toast);
            let _ = toast.show();
        }
        let handle = handle.clone();
        let generation = generation.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(TOAST_SECS)).await;
            if generation.load(Ordering::SeqCst) == my_gen {
                if let Some(toast) = handle.get_webview_window("toast") {
                    let _ = toast.hide();
                }
            }
        });
    });
}

fn should_show_task_toast(payload: &str) -> bool {
    let Ok(task) = serde_json::from_str::<ipc::TaskUpdated>(payload) else {
        return true;
    };
    !is_synthetic_turn_started_task(&task)
}

fn is_synthetic_turn_started_task(task: &ipc::TaskUpdated) -> bool {
    task.task_id.is_none()
        && task.status == "running"
        && task.phase.as_deref() == Some("planning")
        && task.summary == "Turn started"
}

// --- window management helpers ------------------------------------------------------

/// One FSM snapshot → one overlay pose. Background hides immediately; Idle is
/// debounced because the sidecar can briefly report idle between voice
/// sub-states. Every live state shows the pill sized for that face.
fn apply_overlay_for_state(app: &AppHandle, snap: &AppState) {
    let Some(win) = app.get_webview_window("overlay") else {
        return; // window torn down at shutdown; nothing to pose
    };
    // The focused Exec Console owns the voice surface. Showing the overlay even for one
    // frame can steal macOS focus, emit docked=false, and make the in-Exec Console panel
    // slide away before focus returns. Suppress the native overlay at source;
    // a webview-level hidden attribute is too late to prevent focus theft.
    let console_focused = app
        .get_webview_window("console")
        .and_then(|console| console.is_focused().ok())
        .unwrap_or(false);
    if console_focused {
        let _ = win.hide();
        return;
    }
    match snap.state {
        SessionState::Background => {
            OVERLAY_HIDE_GENERATION.fetch_add(1, Ordering::SeqCst);
            let _ = win.hide();
        }
        SessionState::Idle => {
            let my_gen = OVERLAY_HIDE_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(650)).await;
                if OVERLAY_HIDE_GENERATION.load(Ordering::SeqCst) != my_gen {
                    return;
                }
                if let Some(win) = app.get_webview_window("overlay") {
                    let _ = win.hide();
                }
            });
        }
        other => {
            OVERLAY_HIDE_GENERATION.fetch_add(1, Ordering::SeqCst);
            // Onboarding IS the surface during first-run: the FSM still runs so
            // the tutorials can watch state:changed, but the pill must NOT pop
            // over the wizard on every hold/tap gesture. Keep it hidden.
            if onboarding_is_visible(app) {
                let _ = win.hide();
                return;
            }
            overlay::resize_overlay(&win, &state_name(other));
            if !win.is_visible().unwrap_or(false) {
                eprintln!("[surface] pill show reason=state:{}", state_name(other));
                let _ = win.show();
            }
        }
    }
}

/// True while the first-run wizard window is on screen. The wizard is its own
/// full surface, so the pill must not also appear for the gestures the user
/// performs inside it (push-to-talk / hands-free tutorials).
fn onboarding_is_visible(app: &AppHandle) -> bool {
    app.get_webview_window("onboarding")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// Does this board need the pill if the console is not visible? Idle and
/// background tasks are intentionally silent; every other state needs a face
/// for capture/progress/error/approval visibility.
fn state_needs_pill(state: SessionState) -> bool {
    !matches!(state, SessionState::Idle | SessionState::Background)
}

/// The serde `snake_case` name of a state ("ptt_capture", …) — derived via
/// serde itself so this can never drift from what `overlay::size_for` and the
/// TS side match on. Unknown/unserializable falls back to "unknown", which
/// `size_for` deliberately renders big and obvious.
fn state_name(state: SessionState) -> String {
    serde_json::to_value(state)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "unknown".to_string())
}

static OVERLAY_HIDE_GENERATION: AtomicU64 = AtomicU64::new(0);

/// Show the Exec Console control center, optionally navigating after the webview is
/// visible. This is not a session handoff: Exec Console visibility and pill visibility
/// are independent surfaces.
fn show_exec_console_window(app: &AppHandle, page: Option<String>, focus: bool) -> bool {
    let Some(console) = app.get_webview_window("console") else {
        eprintln!("[main] console window missing; cannot show");
        return false;
    };
    foreground_app_for_window(app);
    let _ = console.show();
    if focus {
        let _ = console.set_focus();
    }
    if let Some(page) = page {
        ipc::emit_all(app, ipc::EV_CONSOLE_NAVIGATE, ipc::ConsoleNavigate { page });
    }
    true
}

/// Hide the pill (the "collapse" half of the Flow F handoff). Idempotent.
fn hide_pill(app: &AppHandle) {
    if let Some(pill) = app.get_webview_window("overlay") {
        eprintln!("[surface] pill hide reason=explicit");
        let _ = pill.hide();
    }
}

fn show_pill_for_voice(app: &AppHandle, state: &str, reason: &str) {
    // Onboarding is its own surface: the tutorials draw their own waveform/keycaps,
    // so the pill must never flash for a gesture performed inside the wizard.
    if onboarding_is_visible(app) {
        return;
    }
    let Some(pill) = app.get_webview_window("overlay") else {
        return;
    };
    // Hotkeys call this eager path before the sidecar broadcasts its next state.
    // If Exec Console owns focus, showing the native overlay here steals focus before
    // apply_overlay_for_state's guard can run and makes the docked panel slide.
    let console_focused = app
        .get_webview_window("console")
        .and_then(|console| console.is_focused().ok())
        .unwrap_or(false);
    if console_focused {
        let _ = pill.hide();
        return;
    }
    OVERLAY_HIDE_GENERATION.fetch_add(1, Ordering::SeqCst);
    overlay::resize_overlay(&pill, state);
    if !pill.is_visible().unwrap_or(false) {
        eprintln!("[surface] pill show reason={reason}");
        let _ = pill.show();
    }
}

/// Show the Exec Console without taking over the voice surface. Audio and session state
/// keep running; the pill remains governed by the FSM and can be collapsed
/// explicitly via `collapse_to_pill`/window close paths.
fn show_exec_console_then_collapse_pill(app: &AppHandle) {
    // Bool return signals whether the window existed; nothing follows either
    // way here, so it's intentionally discarded.
    let _ = show_exec_console_window(app, None, true);
}

/// Park the toast at the top-right of the primary display's usable area
/// (16 px margins). Re-run on every show: displays move between toasts.
fn position_toast(win: &tauri::WebviewWindow) {
    let Ok(Some(monitor)) = win.primary_monitor() else {
        return; // headless; leave it wherever the OS put it
    };
    let scale = monitor.scale_factor();
    let pos = monitor.work_area().position.to_logical::<f64>(scale);
    let size = monitor.work_area().size.to_logical::<f64>(scale);
    // Physical → logical before the math, same retina pitfall as the pill.
    let width = win
        .outer_size()
        .map(|s| s.to_logical::<f64>(scale).width)
        .unwrap_or(320.0);
    let _ = win.set_position(LogicalPosition::new(
        pos.x + size.width - width - 16.0,
        pos.y + 16.0,
    ));
}

/// Window lifecycle rules: windows are faces, never processes. Closing any of
/// them just hides it — a running task must survive every ✕ button. Also
/// re-runs the pill's dock-relative math when its display's scale changes
/// (the positioner is stateless by design).
/// TODO(displays): tauri has no display-added/removed event; full multi-
/// display reactivity needs a native observer later.
fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = window.hide();
            // Exec Console ✕ is normally just "close the control center": keep the
            // tray/hotkey daemon running and leave the pill hidden until the
            // next summon. If the console was currently hiding a live/error face,
            // re-announce the board so the pill comes back immediately.
            if window.label() == "console" {
                let app = window.app_handle();
                if let Some(session) = app
                    .try_state::<Arc<BridgeSlot>>()
                    .and_then(|slot| slot.get("console close"))
                {
                    if state_needs_pill(session.state_rx().borrow().state) {
                        tauri::async_runtime::spawn(
                            async move { session.collapse_to_pill().await },
                        );
                    }
                } else if let Some(snap) = app
                    .try_state::<Arc<AppStatus>>()
                    .and_then(|status| status.snapshot.lock().unwrap().clone())
                {
                    if state_needs_pill(snap.state) {
                        apply_overlay_for_state(app, &snap);
                    }
                }
            }
            sync_activation_policy(window.app_handle());
        }
        // IDE redesign (2026-07-15): the Exec Console gaining/losing focus docks or
        // undocks the voice capsule. On focus, the floating overlay pill hands
        // off to the in-IDE docked capsule (hand-off illusion, approach B); on
        // blur, the capsule undocks and the pill returns as the global voice
        // entry point. We only emit the UI hint here — the webviews own the
        // animation. The overlay is re-posed/re-shown for its FSM state on
        // blur so a live/error face is never stranded.
        WindowEvent::Focused(focused) if window.label() == "console" => {
            let app = window.app_handle();
            // Tell the Exec Console (dock the capsule) and the overlay (hide/return).
            let payload = serde_json::json!({ "docked": *focused });
            let _ = app.emit_to("console", "dock:changed", payload.clone());
            let _ = app.emit_to("overlay", "dock:changed", payload);
            if let Some(pill) = app.get_webview_window("overlay") {
                if *focused {
                    // Focused: the docked capsule takes over — retire the pill.
                    let _ = pill.hide();
                } else {
                    // Blur: bring the pill back for whatever the FSM is showing,
                    // re-posed bottom-center so it never returns at a stale spot.
                    let state = app
                        .try_state::<Arc<BridgeSlot>>()
                        .and_then(|slot| slot.get("dock undock"))
                        .map(|session| session.state_rx().borrow().state)
                        .or_else(|| {
                            app.try_state::<Arc<AppStatus>>().and_then(|s| {
                                s.snapshot.lock().unwrap().as_ref().map(|snap| snap.state)
                            })
                        })
                        .unwrap_or(SessionState::Idle);
                    overlay::position_overlay(&pill, &state_name(state));
                    let _ = pill.show();
                }
            }
        }
        WindowEvent::ScaleFactorChanged { .. } if window.label() == "overlay" => {
            let app = window.app_handle();
            let Some(win) = app.get_webview_window("overlay") else {
                return;
            };
            // Which state is the pill showing? Prefer the live bridge board;
            // fall back to the initial-state notebook, because a boot FAILURE
            // makes the error pill visible with an empty bridge slot — skipping
            // the reposition there would strand the visible error pill at a
            // stale physical position on a scale change (the retina pitfall
            // positioner.rs guards against).
            let state = app
                .try_state::<Arc<BridgeSlot>>()
                .and_then(|slot| slot.get("overlay reposition"))
                .map(|session| session.state_rx().borrow().state)
                .or_else(|| {
                    app.try_state::<Arc<AppStatus>>()
                        .and_then(|s| s.snapshot.lock().unwrap().as_ref().map(|snap| snap.state))
                })
                .unwrap_or(SessionState::Idle);
            overlay::position_overlay(&win, &state_name(state));
        }
        _ => {}
    }
}

// --- §9 command surface (webview → core) ---------------------------------------------
// All thin: parse → SidecarBridge / window op. Agent-loop commands reach the
// bridge per-call through the BridgeSlot — an intent that lands during the
// boot window (or after a failed boot) is dropped with a log (slot.get)
// instead of crashing on unmanaged state. Window commands keep their window
// logic HERE and push only FSM side effects through the bridge.
// `rename_all = "snake_case"` is MANDATORY — the TS side (ui/shared/ipc.ts)
// passes snake_case keys; the seam was pinned in Phase 0 and silently breaks
// if an arg name converts to camelCase. Sidecar-backed fire-and-forget calls
// return immediate accepted/coalesced/rejected transport status; completion
// still arrives through domain events.

/// Legacy UI/tray wake command. Physical hotkeys use explicit PTT
/// down/up handlers; this remains for click-based surfaces that cannot be
/// held.
#[tauri::command(rename_all = "snake_case")]
async fn wake(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    mode: Option<Mode>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("wake") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(match mode {
        None => WriteAcceptance::Accepted, // undecided key-down; the resolved gesture follows
        Some(Mode::PushToTalk) => session.wake_tap().await,
        Some(Mode::HandsFree) => session.lock_handsfree().await,
    })
}

/// Legacy UI send command: stop toggle-based capture and run the turn.
#[tauri::command(rename_all = "snake_case")]
async fn send(slot: tauri::State<'_, Arc<BridgeSlot>>) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("send") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(session.wake_tap().await)
}

/// Abort whatever is in flight (escape hatch on every overlay face).
/// Routing: the sidecar's `interrupt` (stops turn, speech, and open gates).
/// Boot-failed special case: with no bridge there is nothing to interrupt, but
/// the error pill's ✕ still routes here — so dismiss it by hand (hide the
/// overlay + clear the sticky error) instead of dead-ending on an empty slot.
#[tauri::command(rename_all = "snake_case")]
async fn cancel(
    app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    status: tauri::State<'_, Arc<AppStatus>>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("cancel") else {
        // No brain (boot failed): the ✕ on the error pill must not no-op.
        hide_pill(&app);
        *status.snapshot.lock().unwrap() = Some(AppState::idle());
        *status.error.lock().unwrap() = None;
        return Ok(WriteAcceptance::Accepted);
    };
    Ok(session.cancel().await)
}

/// Enter Mode 2 directly (UI/tray equivalent of the hands-free chord).
/// Routing: the sidecar's `lock_start`, 1:1.
#[tauri::command(rename_all = "snake_case")]
async fn lock_handsfree(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("lock_handsfree") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(session.lock_handsfree().await)
}

/// Tear the whole session down and park at warm idle.
/// Routing: `interrupt` + `lock_stop` (see `SidecarBridge::end_session`).
#[tauri::command(rename_all = "snake_case")]
async fn end_session(slot: tauri::State<'_, Arc<BridgeSlot>>) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("end_session") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(session.end_session().await)
}

/// Flow D: hide the overlay, let the running turn finish in the background.
/// Routing: bridge-local broadcast mask — the sidecar itself keeps working.
#[tauri::command(rename_all = "snake_case")]
async fn background_current(slot: tauri::State<'_, Arc<BridgeSlot>>) -> Result<(), String> {
    let Some(session) = slot.get("background_current") else {
        return Ok(());
    };
    session.background_current().await;
    Ok(())
}

/// Resolve a human-in-the-loop gate; `id` echoes `agent:approval_needed`.
/// Routing: boolean-only — the sidecar holds AT MOST ONE gate at a time, so
/// its protocol has no id to route by; the `id` here is display/dedupe-only
/// and dropped by design (see `SidecarBridge::approve`).
#[tauri::command(rename_all = "snake_case")]
async fn approve(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
    allow: bool,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("approve") else {
        return Ok(WriteAcceptance::Rejected);
    };
    let _ = id; // single-gate protocol; see doc comment
    Ok(session.approve(allow).await)
}

/// "Not now": suppress wakes for `mins` minutes and silence anything running.
/// Routing: bridge-local snooze flag + `interrupt`/`lock_stop`.
#[tauri::command(rename_all = "snake_case")]
async fn snooze(slot: tauri::State<'_, Arc<BridgeSlot>>, mins: u64) -> Result<(), String> {
    let Some(session) = slot.get("snooze") else {
        return Ok(());
    };
    session.snooze(mins).await;
    Ok(())
}

/// Open the console window and steer it to `page` — one of the console's route keys
/// ("live", "skills", "voice", "perms", "settings", "profile",
/// "session:<id>"). The route rides a `console:navigate` event because the console
/// webview is created once at boot and only ever hidden, so there is no URL
/// to carry it. Opening the Exec Console does not hide or steal ownership of the pill.
/// Routing: window-only — show console + navigate event; no FSM side effect, so
/// the bridge is never touched.
#[tauri::command(rename_all = "snake_case")]
fn open_exec_console(app: AppHandle, page: Option<String>) {
    show_exec_console_then_collapse_pill(&app);
    if let Some(page) = page {
        ipc::emit_all(
            &app,
            ipc::EV_CONSOLE_NAVIGATE,
            ipc::ConsoleNavigate { page },
        );
    }
}

/// Point the app at one stored session and open the console on it (Flow F).
/// Routing: window-only today — one sidecar process = one live VoxSession
/// whose id is already stamped on the board, so there is no session store to
/// point at; showing the console is the whole job and the id is logged + dropped.
#[tauri::command(rename_all = "snake_case")]
async fn expand_session(app: AppHandle, session_id: String) -> Result<(), String> {
    // Exec Console first, collapse on ack - same zero-gap rule as open_exec_console.
    show_exec_console_then_collapse_pill(&app);
    eprintln!("[main] expand_session('{session_id}') ignored: the sidecar has no session store");
    Ok(())
}

/// Reverse of Flow F: hide the console; the re-broadcast state snapshot makes the
/// state pump re-show the pill if a session is still live.
/// Routing: window logic (hide console) here; the FSM nudge (re-announce the
/// unchanged snapshot) goes through the bridge.
#[tauri::command(rename_all = "snake_case")]
async fn collapse_to_pill(
    app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<(), String> {
    if let Some(console) = app.get_webview_window("console") {
        let _ = console.hide();
    }
    let Some(session) = slot.get("collapse_to_pill") else {
        return Ok(());
    };
    session.collapse_to_pill().await;
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
async fn open_core_session(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    store: tauri::State<'_, Arc<store::Store>>,
    auth: tauri::State<'_, Arc<auth::AuthService>>,
    session_id: String,
    cwd: String,
    title: Option<String>,
) -> Result<WriteAcceptance, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    store.ensure_conversation(
        &user_id,
        &session_id,
        &cwd,
        title.as_deref().unwrap_or("Untitled"),
    )?;
    let Some(bridge) = slot.get("open_core_session") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(bridge.open_core_session(session_id, cwd, title).await)
}

#[tauri::command(rename_all = "snake_case")]
async fn focus_core_session(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    session_id: String,
) -> Result<WriteAcceptance, String> {
    let Some(bridge) = slot.get("focus_core_session") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(bridge.focus_core_session(session_id).await)
}

#[tauri::command(rename_all = "snake_case")]
async fn close_core_session(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    session_id: String,
) -> Result<WriteAcceptance, String> {
    let Some(bridge) = slot.get("close_core_session") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(bridge.close_core_session(session_id).await)
}

#[tauri::command(rename_all = "snake_case")]
async fn release_core_voice(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<WriteAcceptance, String> {
    let Some(bridge) = slot.get("release_core_voice") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(bridge.release_core_voice().await)
}

/// Typed input from the console composer (replies stay text-only — no surprise audio).
#[tauri::command(rename_all = "snake_case")]
async fn send_text(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    session_id: String,
    text: String,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("send_text") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(session.send_text(session_id, text).await)
}

/// Select a provider-safe model tier for subsequent turns.
#[tauri::command(rename_all = "snake_case")]
async fn set_model_profile(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    profile: String,
) -> Result<WriteAcceptance, String> {
    if !matches!(profile.as_str(), "fast" | "balanced" | "powerful") {
        return Err(format!("invalid model profile: {profile}"));
    }
    let Some(session) = slot.get("set_model_profile") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(session.set_model_profile(profile).await)
}

/// §9 resize handshake: the overlay webview asks the core to resize its own
/// window so the native frame and the CSS transition animate together.
/// Routing: window-only — pure overlay geometry; no bridge involvement.
#[tauri::command(rename_all = "snake_case")]
fn resize_for(app: AppHandle, state: String) {
    if let Some(win) = app.get_webview_window("overlay") {
        overlay::resize_overlay(&win, &state);
    }
}

/// Persist that the first-run wizard actually finished. Showing onboarding is
/// not completion; only the Finish button should write this marker.
#[tauri::command(rename_all = "snake_case")]
async fn complete_onboarding(
    app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<(), String> {
    // Leaving onboarding, definitively reset voice state: turn practice mode OFF
    // (the agent runs normally from here), end any lingering session (the
    // hands-free tutorial leaves the lock engaged with a hot mic — end_session =
    // interrupt + lock_stop), and WIPE the session so the practice exchange
    // (real text-only turns ran on this same session) leaves no trace in the
    // user's real Live session — not its LLM memory, not its transcript.
    if let Some(session) = slot.get("complete_onboarding") {
        session.set_practice(false).await;
        session.end_session().await;
        session.reset_session().await;
    }
    // Clear the console's event-mirror transcript in lockstep: it accumulated the
    // practice turns while hidden, and the core reset alone can't unwind the
    // events it already delivered.
    ipc::emit_all(&app, ipc::EV_SESSION_RESET, serde_json::json!({}));
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "The onboarding marker location is unavailable.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let marker = dir.join("onboarded");
        std::fs::create_dir_all(&dir)
            .and_then(|()| std::fs::write(&marker, b""))
            .map_err(|_| "The onboarding completion marker could not be saved.".to_string())
    })
    .await
    .map_err(|_| "The onboarding completion marker could not be saved.".to_string())?
}

/// Open System Settings on the Privacy pane for one grant so the onboarding
/// ladder's button lands the user on the exact switch (`"mic"` | `"accessibility"`
/// | `"screen"`). macOS never lets an app flip the switch itself; the wizard's
/// live perms:changed rows confirm the grant once the user does.
/// Routing: OS-only side effect (spawns `open` / native request) — no bridge,
/// no window state.
#[tauri::command(rename_all = "snake_case")]
async fn open_permission(perm: String) -> Result<(), reliability::ServiceError> {
    // Native permission APIs may synchronously coordinate with macOS UI. Keep
    // them off Tauri's event-loop threads; human interaction intentionally has
    // no arbitrary wall-clock timeout.
    tauri::async_runtime::spawn_blocking(move || match perm.as_str() {
        "screen" => {
            let _granted = permissions::request_screen();
            Ok(())
        }
        "accessibility" => {
            permissions::request_accessibility();
            permissions::open_settings(&perm)
        }
        _ => permissions::open_settings(&perm),
    })
    .await
    .map_err(|_| reliability::ServiceError::internal())?
}

/// Open a trusted web URL in the user's default browser. Used by onboarding
/// OAuth starters so provider login never renders inside the Tauri webview.
/// Routing: OS-only side effect; the callback/auth exchange remains owned by
/// the auth bridge slice.
#[tauri::command(rename_all = "snake_case")]
async fn open_external_url(url: String) -> Result<(), reliability::ServiceError> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err(reliability::ServiceError::new(
            "invalid_input",
            "Only HTTP or HTTPS links can be opened externally.",
            false,
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(reliability::ServiceError::new(
            "invalid_input",
            "The link contains invalid control characters.",
            false,
        ));
    }

    #[cfg(target_os = "macos")]
    let (program, args) = ("open", vec![trimmed]);
    #[cfg(target_os = "windows")]
    let (program, args) = ("cmd", vec!["/C", "start", "", trimmed]);
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let (program, args) = ("xdg-open", vec![trimmed]);

    operation::process::run(
        operation::process::ProcessSpec::new(program, operation::policy::FINITE_GIT)
            .args(args)
            .output_limit_bytes(64 * 1024),
        None,
    )
    .await
    .map(|_| ())
    .map_err(|failure| {
        reliability::ServiceError::new(
            failure.error.code,
            "The link could not be opened in the default browser.",
            true,
        )
    })
}

/// Pull the current board + any sticky error. Every webview calls this once on
/// mount because tauri never replays events: a broadcast that fired before the
/// window's listeners registered (notably a fast sidecar-boot FAILURE, which
/// happens within milliseconds of setup) would otherwise be lost, leaving the
/// pill a blank frosted rectangle with the real error gone. The live bridge
/// board wins when present; otherwise the boot notebook ([`AppStatus`]) answers.
/// Routing: read-only — touches no bridge command.
#[tauri::command(rename_all = "snake_case")]
fn get_state(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    status: tauri::State<'_, Arc<AppStatus>>,
) -> InitialState {
    // The bridge's watch board is the freshest truth once it exists; before
    // then (still booting, or boot failed) the notebook is all we have.
    let state = slot
        .bridge
        .lock()
        .unwrap()
        .as_ref()
        .map(|bridge| bridge.state_rx().borrow().clone())
        .or_else(|| status.snapshot.lock().unwrap().clone());
    InitialState {
        state,
        error: status.error.lock().unwrap().clone(),
    }
}

#[tauri::command(rename_all = "snake_case")]
fn get_service_health(slot: tauri::State<'_, Arc<BridgeSlot>>) -> Vec<ServiceHealth> {
    match slot.bridge.lock().unwrap().as_ref() {
        Some(bridge) => {
            let info = bridge.ready_info();
            let core_healthy = bridge.transport_healthy();
            vec![
                ServiceHealth {
                    service: "core",
                    state: if core_healthy {
                        "healthy"
                    } else {
                        "unavailable"
                    },
                    message: if core_healthy {
                        "Exec is ready."
                    } else {
                        "Exec is unavailable."
                    }
                    .into(),
                    retryable: !core_healthy,
                },
                ServiceHealth {
                    service: "audio",
                    state: if info.engine_ok {
                        "healthy"
                    } else {
                        "unavailable"
                    },
                    message: if info.engine_ok {
                        "Voice is ready."
                    } else {
                        "Voice is unavailable; you can continue using text."
                    }
                    .into(),
                    retryable: !info.engine_ok,
                },
            ]
        }
        None => vec![ServiceHealth {
            service: "core",
            state: if slot.booting.load(Ordering::Acquire) {
                "recovering"
            } else {
                "unavailable"
            },
            message: if slot.booting.load(Ordering::Acquire) {
                "Exec is preparing."
            } else {
                "Exec couldn’t start."
            }
            .into(),
            retryable: !slot.booting.load(Ordering::Acquire),
        }],
    }
}

#[tauri::command(rename_all = "snake_case")]
async fn restart_core_service(
    app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<(), ServiceError> {
    if !slot.begin_restart() {
        return Err(ServiceError::new(
            "resource_busy",
            "Exec is already restarting.",
            true,
        ));
    }
    let owned_slot = slot.inner().clone();
    emit_service_health(
        &app,
        ServiceHealth {
            service: "core",
            state: "recovering",
            message: "Exec is recovering.".into(),
            retryable: false,
        },
    );
    if let Some(bridge) = owned_slot.take() {
        if tauri::async_runtime::spawn_blocking(move || bridge.shutdown())
            .await
            .is_err()
        {
            owned_slot.boot_finished();
            return Err(ServiceError::new(
                "internal",
                "Exec could not be stopped safely.",
                true,
            ));
        }
    }
    spawn_core_service(app, owned_slot);
    Ok(())
}

/// Relaunch the complete Exec application through Tauri's controlled exit
/// path. RunEvent::Exit owns managed-process teardown before the new process
/// starts, so this is not a webview reload and cannot orphan child processes.
#[tauri::command]
fn restart_exec(app: AppHandle) {
    app.request_restart();
}

/// Quit Exec through the same controlled teardown path used by the native menu.
#[tauri::command]
fn quit_exec(app: AppHandle) {
    app.exit(0);
}

// --- memory console commands (feature spec T14) ------------------------------------
// These are domain-specific sidecar messages, not typed prompts. Results arrive
// back as `memory:result` / `memory:stats` events via the normal
// ipc.emit_all() mechanism the bridge already uses.

/// Ask the TS sidecar to search memory and emit a `memory:result` event with
/// the bounded hit list. The `query` field is freetext; `kind` optionally
/// restricts to one MemoryKind ('fact', 'episode', etc.).
#[tauri::command(rename_all = "snake_case")]
async fn memory_search(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    query: String,
    kind: Option<String>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_search") else {
        return Err("sidecar not ready".into());
    };
    Ok(session.memory_search(query, kind).await)
}

/// Ask the TS sidecar to fetch one full memory node by id and emit a
/// `memory:item` event.
#[tauri::command(rename_all = "snake_case")]
async fn memory_get(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_get") else {
        return Err("sidecar not ready".into());
    };
    Ok(session.memory_get(id).await)
}

/// Ask the TS sidecar to list full memory nodes and emit a `memory:list` event.
#[tauri::command(rename_all = "snake_case")]
async fn memory_list(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    filters: Option<serde_json::Value>,
    limit: Option<u32>,
    cursor: Option<String>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_list") else {
        return Err("sidecar not ready".into());
    };
    Ok(session.memory_list(filters, limit, cursor).await)
}

/// Ask the TS sidecar to create one memory node and emit a `memory:item` event.
#[tauri::command(rename_all = "snake_case")]
async fn memory_create(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    node: serde_json::Value,
    edges: Option<Vec<serde_json::Value>>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_create") else {
        return Err("sidecar not ready".into());
    };
    Ok(session.memory_create(node, edges.unwrap_or_default()).await)
}

/// Ask the TS sidecar to patch one memory node and emit a `memory:item` event.
#[tauri::command(rename_all = "snake_case")]
async fn memory_update(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
    patch: serde_json::Value,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_update") else {
        return Err("sidecar not ready".into());
    };
    Ok(session.memory_update(id, patch).await)
}

/// Ask the TS sidecar to delete one memory node and emit `memory:changed`.
#[tauri::command(rename_all = "snake_case")]
async fn memory_delete(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_delete") else {
        return Err("sidecar not ready".into());
    };
    Ok(session.memory_delete(id).await)
}

/// Ask the TS sidecar to set or clear one memory node's pinned marker.
#[tauri::command(rename_all = "snake_case")]
async fn memory_pin(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
    pinned: bool,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_pin") else {
        return Err("sidecar not ready".into());
    };
    Ok(session.memory_pin(id, pinned).await)
}

/// Ask the TS sidecar to forget one memory node by id and emit a
/// `memory:changed` event after acknowledgement.
#[tauri::command(rename_all = "snake_case")]
async fn memory_forget(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_forget") else {
        return Err("sidecar not ready".into());
    };
    Ok(session.memory_forget(id).await)
}

/// Ask the TS sidecar to return execm resource stats via a `memory:stats` event.
#[tauri::command(rename_all = "snake_case")]
async fn memory_get_stats(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_get_stats") else {
        return Err("sidecar not ready".into());
    };
    Ok(session.memory_get_stats().await)
}

#[cfg(test)]
mod reliability_tests {
    use super::{BridgeSlot, CORE_RETRY_BACKOFF, CORE_START_ATTEMPTS};

    #[test]
    fn service_restart_has_one_owner() {
        let slot = BridgeSlot::new();
        slot.boot_finished();
        assert!(slot.begin_restart());
        assert!(!slot.begin_restart());
        slot.boot_finished();
        assert!(slot.begin_restart());
    }

    #[test]
    fn runtime_recovery_is_bounded_and_backoff_is_monotonic() {
        assert_eq!(CORE_START_ATTEMPTS, 3);
        assert_eq!(CORE_RETRY_BACKOFF.len(), (CORE_START_ATTEMPTS - 1) as usize);
        assert!(CORE_RETRY_BACKOFF
            .windows(2)
            .all(|window| window[0] <= window[1]));
    }
}
