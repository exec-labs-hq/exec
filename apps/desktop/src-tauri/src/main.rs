//! Composition root — the only file that knows every module. This IS the
//! architecture diagram: one voice host and one coding host.
//!
//! ```text
//!   right Option key ───────┐                               ┌→ overlay (the pill)
//!   tray menu ──────────────┼→ VoiceInputBridge ───────────┤   show/hide/resize
//!   webview invokes ────────┘   ⇄ Voice Input Host          ├→ console    (on demand)
//!                               │ AppState watch channel
//!                               ▼
//!     audio: exec-audiod (the Voice Input Host engine) - the bridge forwards `audio:level`
//!     plus:  context/ focused-app watcher - "don't wake over password managers"
//! ```
//!
//! Why: every other module is deliberately ignorant of its neighbors (the
//! bridge knows nothing about windows, and the tray knows nothing about the Voice Input Host's
//! pipes). This file is the switchboard: delete it and the app is four
//! modules staring at each other in silence. All wiring changes happen here,
//! in exactly one place.
//! How it fits: OS + webview inputs → `VoiceInputBridge` methods → `AppState`
//! watch channel → this file
//! moves windows to match; data events (`ipc.rs`) flow to the webviews
//! straight from the bridge's reader thread.
//!
//! Plain English: when the app starts, this file plugs everything in — the
//! "which app is in front?" helper, the menu-bar icon, and the summon keys
//! first, and then the Exec Console becomes the visible desktop app
//! while Voice Input Host finishes waking up in the background, so a slow voice
//! host never freezes the menu bar; presses that land
//! in those first seconds are noted in the log and dropped. If the
//! Voice Input Host won't start at all, the app still boots: the pill shows an error
//! face with the exact reason, and the log says how to fix it. Once the
//! voice host is up, little background loops run forever: one watches the
//! situation board and shows/hides/resizes the pill to match. The Exec Console is the
//! normal desktop control center; the pill is the separate
//! voice surface that appears only when summoned. Loudness for the pill's
//! waveform arrives straight from the voice host. The
//! voice keys are physical and deterministic:
//! hold right Option to capture, release to send, right Option + right Command
//! for hands-free, and Escape to end voice.

// Hide the console window on Windows release builds; harmless elsewhere.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent_tools;
mod auth;
// Native child-webview surface behind the built-in Browser tab.
mod browser;
// Computer Use mirror surface, screen capture, and telemetry.
mod cloud_api;
mod computer;
mod context;
mod daemon_supervisor;
mod diagnostics;
mod doc;
mod event_sink;
mod execution_context;
mod fs;
mod notification_activation;
// Modifier-only summon source: macOS right Option key.
mod harness_host;
mod hotkey;
mod instance_lock;
// Shared bounded NDJSON writer for supervised child processes.
mod ipc;
mod ndjson;
mod operation;
// macOS privacy-grant deep links + screen-grant detection.
mod permissions;
mod qa;
pub mod reliability;
#[cfg(target_os = "windows")]
mod windows_shell;
mod system;
mod workspace_paths;
// Host↔Voice Input Host seam: NDJSON protocol + the bridge process manager.
mod state;
mod store;
mod tauri_capabilities;
mod usage_sync;
mod voice_input;

#[cfg(test)]
mod integration_tests;

use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use exec_fatal_record::{
    BuildIdentity, FatalRecorder, ProcessIdentity, RunSentinel, SequenceSource,
};
use serde::Serialize;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Listener, Manager, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tokio::sync::watch;

use context::FocusedApp;
use ipc::ErrorEvent;
use reliability::ServiceError;
use state::{AppState, Mode, SessionState};
use voice_input::bridge::{VoiceInputBridge, WriteAcceptance};

// --- tuning constants ----------------------------------------------------------

/// Exec keeps its runtime implementation detail invisible while it makes a
/// small, bounded recovery attempt. An exhausted cycle is surfaced as an Exec
/// recovery state, not as a stream of technical startup failures.
const VOICE_INPUT_START_ATTEMPTS: u8 = 3;
const VOICE_INPUT_RETRY_BACKOFF: [Duration; 2] =
    [Duration::from_millis(300), Duration::from_secs(1)];

/// Voice remains compiled but dormant until its process and health model are
/// repaired independently from coding conversations.
const VOICE_INPUT_ENABLED: bool = false;

/// "Snooze for the rest of today", approximated as 12 h — std has no local
/// calendar, and a timezone crate isn't worth adding for a menu item yet.
const SNOOZE_TODAY_MINS: u64 = 12 * 60;

#[cfg(unix)]
static SIGNAL_MARKER_FD: AtomicI32 = AtomicI32::new(-1);

#[cfg(unix)]
const SIGTERM_MARKER: &[u8] = b"SIGTERM\n";
#[cfg(unix)]
const SIGINT_MARKER: &[u8] = b"SIGINT\n";

/// OS signal context permits only the pre-opened descriptor and one `write(2)`.
/// No allocation, lock, logging, Tauri access, or normal recorder work is safe
/// here. Bootstrap classifies the marker on the following launch.
#[cfg(unix)]
extern "C" fn termination_signal_handler(signal: libc::c_int) {
    let descriptor = SIGNAL_MARKER_FD.load(Ordering::Relaxed);
    if descriptor < 0 {
        return;
    }
    let marker = if signal == libc::SIGTERM {
        SIGTERM_MARKER
    } else {
        SIGINT_MARKER
    };
    unsafe {
        let _ = libc::write(descriptor, marker.as_ptr().cast(), marker.len());
        libc::_exit(128 + signal);
    }
}

// --- the brain slot ---------------------------------------------------------------

/// Late-binding holder for the Voice Input Host bridge. setup()
/// manages it EMPTY before any window/tray exists; the async boot task fills
/// it exactly once when the Voice Input Host handshake completes. Booting the
/// host takes seconds (worst case the 15 s handshake timeout), and blocking
/// setup on it would freeze the app UI-less - no tray, no hotkey, and no
/// distinction from a failed launch - on every slow boot. With the
/// slot, the tray and hotkey exist immediately and any intent that arrives
/// during the boot window is dropped with a log line instead of freezing (or
/// crashing on unmanaged state). If the host fails to boot the slot stays
/// empty forever - the error face (see `boot_failed`) tells the user why.
///
/// Plain English: a labelled empty box put on the shelf the moment the app
/// starts. The voice host is assembled in a back room and placed into the box
/// when ready; until then anyone reaching for the host finds the box empty
/// and simply notes it in the log instead of waiting at the shelf.
pub struct BridgeSlot {
    bridge: Mutex<Option<Arc<VoiceInputBridge>>>,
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
    fn fill(&self, bridge: Arc<VoiceInputBridge>) {
        *self.bridge.lock().unwrap() = Some(bridge);
    }

    fn take(&self) -> Option<Arc<VoiceInputBridge>> {
        self.bridge.lock().unwrap().take()
    }

    /// The bridge, or `None` while boot is still running (or after it failed).
    fn get(&self, what: &str) -> Option<Arc<VoiceInputBridge>> {
        if !VOICE_INPUT_ENABLED {
            return None;
        }
        let bridge = self.bridge.lock().unwrap().clone();
        if bridge.is_none() {
            eprintln!(
                "[bridge] {what} ignored: Voice Input Host is still booting (or failed to start)"
            );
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
/// never replays events, and a fast Voice Input Host boot failure fires its `error` +
/// `state:changed` within milliseconds - before the overlay's React listeners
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
    /// Latest engine-boundary microphone privacy state.
    muted: bool,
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
fn spawn_voice_input_service(app: AppHandle, slot: Arc<BridgeSlot>) {
    tauri::async_runtime::spawn(async move {
        for attempt in 1..=VOICE_INPUT_START_ATTEMPTS {
            match VoiceInputBridge::spawn(app.clone()).await {
                Ok(bridge) => {
                    let info = bridge.ready_info();
                    eprintln!(
                        "[boot] Voice Input Host ready: realtime_model={} voice_ok={} engine_ok={}",
                        info.realtime_model, info.voice_ok, info.engine_ok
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
                        if let Ok(Some(session)) =
                            auth::ensure_or_request_refresh(&app, auth.inner(), 10).await
                        {
                            bridge.update_auth(
                                session.token,
                                session.expires_at,
                                session.generation,
                            );
                        }
                    }
                    spawn_state_pump(app, &bridge);
                    return;
                }
                Err(error) if attempt < VOICE_INPUT_START_ATTEMPTS => {
                    eprintln!("[boot] Voice Input Host start attempt {attempt}/{VOICE_INPUT_START_ATTEMPTS} failed: {error}");
                    tokio::time::sleep(VOICE_INPUT_RETRY_BACKOFF[(attempt - 1) as usize]).await;
                }
                Err(error) => {
                    eprintln!("[boot] Voice Input Host recovery exhausted after {VOICE_INPUT_START_ATTEMPTS} attempts: {error}");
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
fn recover_voice_input_service(app: AppHandle, slot: Arc<BridgeSlot>) {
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
        spawn_voice_input_service(app, slot);
    });
}

// --- entry point ----------------------------------------------------------------

fn main() {
    // Install fatal evidence before constructing Tauri. This path intentionally
    // has no Tauri, SQLite, or async-runtime dependency because a main-thread
    // panic may abort while those subsystems are unavailable.
    let (run_sentinel, sentinel_context, fatal_recorder) = install_fatal_panic_hook();
    maybe_trigger_fatal_test();
    sentinel_context.publish("desktop.started");
    let sentinel_context_for_setup = sentinel_context.clone();

    // Minted before the builder so the protocol handler and the commands share
    // one registry. Two registries would mean a capability that exists for the
    // command layer and does not exist for the reader.
    let document_registry = doc::DocumentRegistry::new();
    let registry_for_protocol = document_registry.clone();

    let builder = tauri::Builder::default()
        .manage(document_registry)
        // Per-tab navigation state for the built-in browser, shared by every
        // browser_* command. See src/browser/mod.rs.
        .manage(browser::BrowserState::default())
        .manage(computer::ComputerState::default())
        // Serves document bytes from an open descriptor, addressed only by an
        // opaque capability. See src/doc/protocol.rs.
        .register_uri_scheme_protocol(doc::protocol::SCHEME, move |_app, request| {
            doc::protocol::handle(&registry_for_protocol, &request)
        })
        // The Computer use mirror's live frame, for the Console webview only.
        // See src/computer/frame.rs.
        .register_asynchronous_uri_scheme_protocol(computer::frame::SCHEME, computer::frame::handle)
        // Autostart via launch agent; actual enable/disable is a console setting later.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .menu(build_app_menu)
        .on_menu_event(handle_app_menu_event);

    let legacy_invoke_handler: Box<tauri::ipc::InvokeHandler<tauri::Wry>> =
        Box::new(tauri::generate_handler![
            wake,
            send,
            cancel,
            set_voice_muted,
            retry_voice,
            lock_handsfree,
            end_session,
            snooze,
            open_exec_console,
            expand_session,
            collapse_to_pill,
            bind_voice_conversation,
            unbind_voice_conversation,
            release_voice_input,
            permission_status,
            request_permission_setup,
            get_state,
            get_service_health,
            restart_core_service,
            restart_exec,
            quit_exec,
            cancel_console_close,
            reveal_auth_window,
            auth::sync_clerk_session,
            auth::session_clear::clear_clerk_session,
            notification_activation::take_notification_activation,
            auth::get_clerk_client_token,
            auth::save_clerk_client_token,
            auth::clear_clerk_client_token,
            auth::get_clerk_auth_epoch,
            auth::session_clear::sign_out_clerk,
            auth::session_clear::finish_clerk_sign_out,
            auth::clerk_oauth_callback_url,
            auth::take_clerk_oauth_callback,
            auth::clerk_fapi_request,
            doc::open_document,
            doc::close_document,
            fs::commands::dialog::pick_folder,
            browser::browser_create,
            browser::browser_navigate,
            browser::browser_back,
            browser::browser_forward,
            browser::browser_reload,
            browser::browser_set_bounds,
            browser::browser_set_visible,
            browser::browser_snapshot,
            browser::browser_set_frozen,
            browser::browser_close,
            browser::browser_release,
            browser::browser_eval,
            browser::browser_open_devtools,
            browser::browser_detach,
            browser::browser_reattach,
            browser::browser_clear_data,
            browser::browser_history_list,
            browser::browser_history_suggest,
            browser::browser_history_delete,
            browser::browser_history_clear,
            browser::browser_history_icons,
            browser::browser_passwords_list,
            browser::browser_passwords_for_tab,
            browser::browser_password_fill,
            browser::browser_password_answer,
            browser::browser_password_delete,
            browser::browser_import_sources,
            browser::browser_import,
            browser::browser_profiles,
            browser::browser_profile_switch,
            browser::browser_profile_create,
            browser::browser_profile_sync,
            browser::browser_profile_delete,
            browser::mcp::browser_mcp_status,
            browser::mcp::browser_agent_tabs,
            browser::mcp::browser_agent_capacity,
            computer::computer_take_over,
            computer::computer_return_to_sandbox,
            computer::computer_close,
            computer::computer_agent_capacity,
            system::get_local_hostname,
        ]);

    builder
        .invoke_handler(move |invoke| {
            if daemon_supervisor::harness::handles_harness_stream(invoke.message.command()) {
                daemon_supervisor::harness::route_harness_stream_invoke(invoke)
            } else if daemon_supervisor::pty::handles_pty_stream(invoke.message.command()) {
                daemon_supervisor::pty::route_pty_stream_invoke(invoke)
            } else if daemon_supervisor::handles_core_unary(invoke.message.command()) {
                daemon_supervisor::route_core_invoke(invoke)
            } else {
                legacy_invoke_handler(invoke)
            }
        })
        .on_window_event(handle_window_event)
        // A Console UI load (launch or Reload) starts with no browser tabs, so
        // any native browser pages left from the previous load have no owner.
        .on_page_load(|webview, payload| {
            if webview.label() == "console"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                browser::release_all_tabs(webview.app_handle());
            }
        })
        .setup(move |app| {
            app.manage(fatal_recorder.clone());
            app.manage(sentinel_context_for_setup.clone());
            qa::validate_profile(app.handle()).map_err(std::io::Error::other)?;
            if qa::enabled() {
                std::fs::create_dir_all(qa::home_root(app.handle())?)?;
            }
            if let (Ok(visible), Ok(private)) = (
                workspace_paths::visible_roots(app.handle()),
                workspace_paths::private_roots(app.handle()),
            ) {
                fatal_recorder.set_workspace_roots([visible.root, private.root]);
            }
            setup_app(app)
        })
        // build+run (instead of the one-shot run) so the exit event is
        // observable: the Voice Input Host child MUST be stopped and reaped on quit or
        // a headless node process outlives the app.
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(supervisor) =
                    app_handle.try_state::<Arc<daemon_supervisor::DaemonSupervisor>>()
                {
                    supervisor.shutdown();
                }
                // Quit while Voice Input Host is still booting leaves the slot empty;
                // the child (if one was spawned) still dies promptly on
                // its own via stdin EOF when our pipes close with the process.
                if let Some(slot) = app_handle.try_state::<Arc<BridgeSlot>>() {
                    if let Some(bridge) = slot.get("exit shutdown") {
                        // Blocks ≤2 s (bridge shutdown grace) — exit path only.
                        bridge.shutdown();
                    }
                }
                sentinel_context.publish("desktop.shutdown");
                if sentinel_context.shutdown() {
                    run_sentinel.mark_graceful();
                } else {
                    run_sentinel.record_shutdown_timeout();
                }
            }
        });
}

/// Local packaged-build proof hook.
///
/// This is intentionally reachable only through the inherited process
/// environment, never through renderer input or a network request. It creates
/// a controlled local abort so release validation can prove that the signed
/// application's panic hook persists evidence before `panic_cannot_unwind`.
fn maybe_trigger_fatal_test() {
    match std::env::var("EXEC_FATAL_TEST_TRIGGER").as_deref() {
        Ok("nounwind") => panic_across_nounwind_boundary(),
        Ok("sigterm") => trigger_sigterm(),
        Ok("sigint") => trigger_sigint(),
        // This exits only after bootstrap has classified a retained prior run.
        // The packaged proof reads that durable classification after exit.
        Ok("verify-prior-run") => std::process::exit(0),
        _ => {}
    }
}

extern "C" fn panic_across_nounwind_boundary() {
    panic!("EXEC_FATAL_TEST_TRIGGER=nounwind");
}

#[cfg(unix)]
fn raise_termination_signal(signal: libc::c_int) {
    if unsafe { libc::raise(signal) } != 0 {
        std::process::abort();
    }
}

#[cfg(unix)]
fn trigger_sigterm() {
    raise_termination_signal(libc::SIGTERM);
}

#[cfg(unix)]
fn trigger_sigint() {
    raise_termination_signal(libc::SIGINT);
}

#[cfg(not(unix))]
fn trigger_sigterm() {
    std::process::abort();
}

#[cfg(not(unix))]
fn trigger_sigint() {
    std::process::abort();
}

fn install_fatal_panic_hook() -> (
    Arc<RunSentinel>,
    Arc<exec_fatal_record::SentinelContextWriter>,
    Arc<FatalRecorder>,
) {
    let parent_pid = {
        #[cfg(unix)]
        {
            Some(unsafe { libc::getppid() as u32 })
        }
        #[cfg(not(unix))]
        {
            None
        }
    };
    let channel = if cfg!(debug_assertions) {
        "development"
    } else {
        "packaged"
    };
    let recorder = Arc::new(FatalRecorder::bootstrap(
        BuildIdentity {
            app_version: env!("CARGO_PKG_VERSION").into(),
            commit_sha: option_env!("EXEC_BUILD_COMMIT").unwrap_or("unknown").into(),
            channel: channel.into(),
            os: std::env::consts::OS.into(),
            os_version: platform_os_version(),
            arch: std::env::consts::ARCH.into(),
        },
        ProcessIdentity {
            epoch: uuid::Uuid::new_v4().to_string(),
            pid: std::process::id(),
            parent_pid,
            started_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        },
        SequenceSource::default(),
    ));
    // This is the minimal hook stage. It is installed as soon as the safe
    // diagnostics sink exists, before sentinel setup or any Tauri state.
    let previous = std::panic::take_hook();
    let recorder_for_hook = recorder.clone();
    std::panic::set_hook(Box::new(move |info| {
        recorder_for_hook.record_panic(info);
        previous(info);
    }));

    let run_sentinel = Arc::new(recorder.begin_run());
    let sentinel_context = Arc::new(run_sentinel.start_context_writer());
    install_termination_marker(&run_sentinel);
    (run_sentinel, sentinel_context, recorder)
}

fn platform_os_version() -> String {
    #[cfg(unix)]
    {
        let mut details = std::mem::MaybeUninit::<libc::utsname>::uninit();
        if unsafe { libc::uname(details.as_mut_ptr()) } == 0 {
            let details = unsafe { details.assume_init() };
            return unsafe { std::ffi::CStr::from_ptr(details.release.as_ptr()) }
                .to_string_lossy()
                .into_owned();
        }
    }
    "unknown".into()
}

fn install_termination_marker(sentinel: &RunSentinel) {
    #[cfg(unix)]
    if let Some(descriptor) = sentinel.open_signal_marker() {
        SIGNAL_MARKER_FD.store(descriptor, Ordering::Release);
        unsafe {
            libc::signal(
                libc::SIGTERM,
                termination_signal_handler as *const () as libc::sighandler_t,
            );
            libc::signal(
                libc::SIGINT,
                termination_signal_handler as *const () as libc::sighandler_t,
            );
        }
    }
}

// --- boot wiring (runs once, before the event loop) -----------------------------

/// Build every long-lived object and connect the seams. Order matters and is
/// commented inline; anything that can fail loudly should fail here, at boot,
/// not mid-conversation.
fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // Start as accessory only for the short setup interval before the real
    // desktop window is shown. Showing that window switches
    // the app back to Regular so the Dock icon and native menu appear.
    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Accessory);

    // 1. The bridge SLOT — managed empty, filled by the boot task in step 6.
    //    Every intent surface (tray, hotkey, the 13 webview commands, window
    //    events) reaches Voice Input Host through it and drops intents (with a log)
    //    while boot is still running. Blocking setup on the boot itself would
    //    freeze the app UI-less — no tray, no hotkey — for up to the 15 s
    //    Voice Input Host handshake timeout on a slow launch.
    let slot = Arc::new(BridgeSlot::new());
    app.manage(slot.clone());

    // 1b. The initial-state notebook: a webview that mounts after a broadcast
    //     pulls the current picture from here (get_state). Managed before the
    //     boot task so a fast boot FAILURE has somewhere to record its error.
    let status = Arc::new(AppStatus::default());
    app.manage(status.clone());

    // The desktop takes a lightweight GUI-instance lock only. `execd` owns the
    // data-root lock, migrations, Store, durable services, and background work.
    let data_root = app.path().app_data_dir()?;
    app.manage(instance_lock::InstanceLock::acquire(&data_root)?);
    // Browser profiles: history, saved passwords, sign-ins. Opened after the
    // instance lock so only one Exec ever writes their files; never fails setup.
    app.manage(browser::BrowserProfile::open(&data_root));
    browser::resume_removals(app.handle().clone());

    // Clerk remains in the desktop because it owns the webview session. The
    // client presents its public principal to execd and answers short-lived
    // credential requests on the authenticated reverse channel.
    let auth_service = auth::AuthService::with_storage(&data_root);
    if !app.manage(auth_service.clone()) {
        return Err("authentication state was already initialized".into());
    }
    let supervisor =
        daemon_supervisor::DaemonSupervisor::new(app.handle().clone(), auth_service)
            .map_err(|_| std::io::Error::other("Exec could not prepare its local engine."))?;
    app.manage(supervisor.clone());
    supervisor.start_in_background();

    finish_application_setup(app.handle(), slot)
}

/// Complete ordinary application wiring only after local storage is current.
/// Hidden webviews are created here, so none can issue a database command while
/// a migration transaction is still running.
fn finish_application_setup(
    app: &AppHandle,
    slot: Arc<BridgeSlot>,
) -> Result<(), Box<dyn std::error::Error>> {
    for label in ["console", "auth"] {
        create_configured_window(app, label)?;
    }
    if qa::enabled() {
        slot.boot_finished();
        qa::start(app).map_err(std::io::Error::other)?;
        return Ok(());
    }
    if qa::dev_attach_enabled() {
        qa::start(app).map_err(std::io::Error::other)?;
    }
    notification_activation::install(app)?;
    let callback_app = app.clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            if let Err(error) = auth::enqueue_browser_callback(&callback_app, url) {
                eprintln!("[auth] ignored browser callback: {error}");
            }
        }
    });
    if let Some(urls) = app.deep_link().get_current()? {
        for url in urls {
            if let Err(error) = auth::enqueue_browser_callback(app, url) {
                eprintln!("[auth] ignored startup browser callback: {error}");
            }
        }
    }
    auth::browser::start_development_listener(app.clone())?;

    // Tray status item. Before Voice Input Host: the tray is the
    // app's only permanent presence and must appear instantly.
    build_tray(app, slot.clone())?;

    // macOS grants are app-wide facts, not Voice Input state. Start the
    // non-prompting monitor before the optional Voice branch so Settings works
    // while every permission-consuming feature is disabled or unavailable.
    permissions::spawn_monitor(app.clone());

    // 5. Voice Input Host. It is booted on a background task so a slow or
    //    wedged handshake never blocks the tray or hotkey above. No audio
    //    engine is built host-side: exec-audiod owns the microphone, and the bridge's
    //    reader thread emits `audio:level` from the host's `level` frames. The
    //    state pump attaches here too - before the host exists there is no
    //    state to mirror. If spawn/handshake fails the app STILL boots:
    //    `boot_failed` puts the pill on its error face with the exact reason
    //    (the slot stays empty, so later intents are dropped with a log).
    // The bridge reports a ready-runtime failure internally. This composition
    // root owns the bounded recovery cycle so transient runtime failures never
    // become user-visible technical errors.
    if VOICE_INPUT_ENABLED {
        let focus_rx = context::spawn_focused_app_watcher();
        let tracker: Arc<Mutex<VoiceKeyTracker>> = Arc::default();
        spawn_voice_key_source(app.clone(), slot.clone(), tracker, focus_rx);

        let recovery_app = app.clone();
        let recovery_slot = slot.clone();
        app.listen("exec:voice-input-runtime-failed", move |_| {
            recover_voice_input_service(recovery_app.clone(), recovery_slot.clone());
        });
        spawn_voice_input_service(app.clone(), slot.clone());
    } else {
        slot.boot_finished();
        eprintln!("[boot] Voice Input is disabled");
    }

    // Both windows stay hidden until Clerk resolves the saved session. A
    // signed-in session shows the Console from `sync_clerk_session`; a
    // signed-out one asks for the auth window via `reveal_auth_window`.
    Ok(())
}

fn create_configured_window(app: &AppHandle, label: &str) -> tauri::Result<()> {
    if app.get_webview_window(label).is_some() {
        return Ok(());
    }
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == label)
        .cloned()
        .ok_or_else(|| tauri::Error::WindowNotFound)?;
    tauri::WebviewWindowBuilder::from_config(app, &config)?.build()?;
    Ok(())
}

// --- native app menu -------------------------------------------------------------

/// Native menu bar for Exec Console. Startup still uses Accessory mode, so
/// this menu appears only when the app has a regular foreground window.
fn build_app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let open_exec_console_file =
        MenuItemBuilder::with_id("app_open_exec_console_file", "Open Exec Console…")
            .accelerator("CmdOrCtrl+,")
            .build(app)?;
    let open_exec_console_view =
        MenuItemBuilder::with_id("app_open_exec_console_view", "Open Exec Console").build(app)?;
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
    ["console", "auth"]
        .iter()
        .filter_map(|label| app.get_webview_window(label))
        .find(|win| win.is_visible().unwrap_or(false))
}

#[cfg(target_os = "macos")]
fn foreground_app_for_window(app: &AppHandle) {
    if qa::isolated() {
        return;
    }
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    let _ = app.show();
}

#[cfg(not(target_os = "macos"))]
fn foreground_app_for_window(_app: &AppHandle) {}

#[cfg(target_os = "macos")]
fn sync_activation_policy(app: &AppHandle) {
    if qa::isolated() {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        return;
    }
    let regular_window_visible = ["console", "auth"]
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

/// Voice Input Host spawn or handshake failed. The app must still boot.
/// Three things, in order: log the exact cause with fix guidance (stderr is
/// the support channel), tell every webview via a stable safe `error` event,
/// and put the board on `SessionState::Error` so
/// the pill shows its error face (S8) instead of sitting silently idle. The
/// slot stays empty forever after this — no panic, no fake Idle.
fn boot_failed(app: &AppHandle, cause: &str) {
    eprintln!("[boot] Voice Input Host failed to start: {cause}");
    eprintln!(
        "[boot] fix guidance: is node installed? does <voxroot>/packages/core/node_modules/.bin/tsx exist? \
         (run `make install` at the exec repo root; set EXEC_TS_ROOT if the app can't find it)"
    );
    let error = ErrorEvent {
        kind: "voice_input_boot".to_string(),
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
    // starts; broadcast the Error snapshot.
    ipc::emit_all(app, ipc::EV_STATE_CHANGED, snap);
}

/// The auth page calls this once Clerk reports signed-out or failed, so the
/// window never appears before it knows which screen it will show.
#[tauri::command]
fn reveal_auth_window(app: AppHandle) {
    if !qa::isolated() {
        show_auth_window(&app);
    }
}

fn show_auth_window(app: &AppHandle) -> bool {
    let Some(win) = app.get_webview_window("auth") else {
        eprintln!("[auth] returning-user window missing");
        return false;
    };
    if !qa::windows_ready() {
        return true;
    }
    foreground_app_for_window(app);
    let _ = win.show();
    if !qa::isolated() {
        let _ = win.set_focus();
    }
    true
}

// --- tray (report §5.2) ----------------------------------------------------------

/// Status-bar item: the app's only permanent visible presence. Every entry is
/// a thin jump into [`VoiceInputBridge`] (resolved through [`BridgeSlot`]
/// so the tray can exist before the brain finished booting) or a window op —
/// no logic lives in menus.
fn build_tray(app: &AppHandle, slot: Arc<BridgeSlot>) -> tauri::Result<()> {
    let open_exec_console_item =
        MenuItemBuilder::with_id("open_exec_console", "Open Exec Console…")
            .accelerator("CmdOrCtrl+,")
            .build(app)?;
    // Permission health deliberately has NO tray entry: the only honest
    // snapshot lives on the independent perms:changed stream (permissions.rs),
    // rendered in the console PermsPage.
    // A tray submenu would need that same live feed wired in; hardcoded
    // rows here previously claimed ✓ regardless of the real TCC state.
    let menu = if VOICE_INPUT_ENABLED {
        let wake_item = MenuItemBuilder::with_id("wake", "Start voice").build(app)?;
        let handsfree_item =
            MenuItemBuilder::with_id("handsfree", "Start hands-free").build(app)?;
        let snooze_menu = SubmenuBuilder::new(app, "Snooze")
            .text("snooze_15", "For 15 minutes")
            .text("snooze_60", "For 1 hour")
            .text("snooze_today", "For the rest of today")
            .build()?;
        MenuBuilder::new(app)
            .item(&wake_item)
            .item(&handsfree_item)
            .separator()
            .item(&snooze_menu)
            .item(&open_exec_console_item)
            .separator()
            .item(&PredefinedMenuItem::quit(app, Some("Quit Exec"))?)
            .build()?
    } else {
        MenuBuilder::new(app)
            .item(&open_exec_console_item)
            .separator()
            .item(&PredefinedMenuItem::quit(app, Some("Quit Exec"))?)
            .build()?
    };

    let mut tray = TrayIconBuilder::with_id("exec-tray")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .tooltip(if VOICE_INPUT_ENABLED {
            "Exec - voice agent"
        } else {
            "Exec"
        })
        .on_menu_event(move |app, event| {
            // Session items resolve the brain per-click: an empty slot (still
            // booting) drops the click with a log instead of blocking. Window
            // window items never need the brain at all.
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
    /// True while a direct microphone permission read is in flight. The key-up
    /// path clears this so a late read can never start capture after release.
    ptt_pending: bool,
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
                t.ptt_pending = false;
            }
            let s = session.clone();
            tauri::async_runtime::spawn(async move { s.end_session().await });
        }
    };
    hotkey::spawn_fn_key_listener(ptt_down, ptt_up, handsfree, escape);
}

fn on_ptt_down(
    app: &AppHandle,
    session: &Arc<VoiceInputBridge>,
    tracker: &Arc<Mutex<VoiceKeyTracker>>,
    focus_rx: &watch::Receiver<Option<FocusedApp>>,
) {
    // Inside Exec, voice belongs to the session UI. A system-wide key firing
    // here would start a second, competing capture while the user is typing.
    if exec_is_frontmost() {
        return;
    }
    if context::is_sensitive_context(&focus_rx.borrow()) {
        eprintln!("[hotkey] ptt suppressed: sensitive app in focus");
        return;
    }
    {
        let mut t = tracker.lock().unwrap();
        if t.ptt_active || t.ptt_pending {
            return;
        }
        t.ptt_pending = true;
    }
    let app = app.clone();
    let s = session.clone();
    let tracker = tracker.clone();
    tauri::async_runtime::spawn(async move {
        if !voice_microphone_granted(&app).await {
            tracker.lock().unwrap().ptt_pending = false;
            return;
        }
        let should_start = {
            let mut t = tracker.lock().unwrap();
            if !t.ptt_pending {
                false
            } else {
                t.ptt_pending = false;
                t.ptt_active = true;
                true
            }
        };
        if should_start {
            s.ptt_start().await;
        }
    });
}

fn on_ptt_up(session: &Arc<VoiceInputBridge>, tracker: &Arc<Mutex<VoiceKeyTracker>>) {
    let should_stop = {
        let mut t = tracker.lock().unwrap();
        if t.ptt_pending {
            t.ptt_pending = false;
            false
        } else {
            let active = t.ptt_active;
            t.ptt_active = false;
            active
        }
    };
    if should_stop {
        let s = session.clone();
        tauri::async_runtime::spawn(async move { s.ptt_stop().await });
    }
}

fn on_handsfree_start(
    app: &AppHandle,
    session: &Arc<VoiceInputBridge>,
    tracker: &Arc<Mutex<VoiceKeyTracker>>,
    focus_rx: &watch::Receiver<Option<FocusedApp>>,
) {
    // Same rule as push-to-talk: the global chord is for outside Exec only.
    if exec_is_frontmost() {
        return;
    }
    if context::is_sensitive_context(&focus_rx.borrow()) {
        eprintln!("[hotkey] handsfree suppressed: sensitive app in focus");
        return;
    }
    {
        let mut t = tracker.lock().unwrap();
        t.ptt_active = false;
    }
    let app = app.clone();
    let s = session.clone();
    tauri::async_runtime::spawn(async move {
        if voice_microphone_granted(&app).await {
            s.lock_handsfree().await;
        }
    });
}

/// Check the microphone grant at the Voice admission boundary.
///
/// This is deliberately separate from whether the Voice Input Host or an audio
/// device is healthy. A granted macOS permission cannot make a broken engine
/// healthy, and an engine failure cannot change the macOS permission row.
async fn voice_microphone_granted(app: &AppHandle) -> bool {
    let state = tauri::async_runtime::spawn_blocking(|| permissions::snapshot().microphone)
        .await
        .unwrap_or(permissions::PermissionState::Unknown);
    match state {
        permissions::PermissionState::Granted => true,
        permissions::PermissionState::NotGranted => {
            ipc::emit_all(
                app,
                ipc::EV_ERROR,
                ErrorEvent {
                    kind: "microphone_permission".into(),
                    message: "Microphone access is not granted. Open Permissions to allow it."
                        .into(),
                    fix_deeplink: None,
                    transient: false,
                },
            );
            false
        }
        permissions::PermissionState::Unknown => {
            ipc::emit_all(
                app,
                ipc::EV_ERROR,
                ErrorEvent {
                    kind: "microphone_permission".into(),
                    message:
                        "Exec couldn't verify microphone access. Open Permissions and try again."
                            .into(),
                    fix_deeplink: None,
                    transient: false,
                },
            );
            false
        }
    }
}

// --- background pumps -------------------------------------------------------------

/// Mirror the FSM board into window management: hide the pill at rest, show
/// and reshape it for every live state. Window ops only - Voice Input Host
/// is the single emitter of `state:changed`; emitting it here too would
/// double-fire every transition in the UI.
fn spawn_state_pump(app: AppHandle, session: &Arc<VoiceInputBridge>) {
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
            // Err = the bridge dropped, which only happens at shutdown.
            if rx.changed().await.is_err() {
                break;
            }
        }
    });
}

// No level pump here: mic loudness (`audio:level`) is emitted by the bridge's
// reader thread straight from Voice Input Host `level` frames. exec-audiod owns the
// microphone and the desktop host never opens a capture stream.

// --- window management helpers ------------------------------------------------------

/// Minimum interval between close clicks to prevent an accidental double-click
/// bounce from immediately triggering the unresponsive-renderer fallback.
const CONSOLE_CLOSE_DEBOUNCE_MS: u64 = 350;

/// A deliberate second close request within this window (after the debounce
/// period) is read as "the quit confirmation never appeared" - the renderer is
/// wedged, crashed, or still booting - so the close falls back to the safe
/// background hide. This keeps the ✕ from ever becoming a dead control without
/// needing a renderer acknowledgement round-trip.
const CONSOLE_CLOSE_FALLBACK_WINDOW_MS: u64 = 3000;

/// Monotonic-clock timestamp (ms) of the last Exec Console close request, used
/// only to detect the rapid second ✕ above. `0` means "no prior request".
static LAST_CONSOLE_CLOSE_REQUEST_MS: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, PartialEq, Eq)]
enum ConsoleCloseAction {
    /// Drop as an accidental rapid double-click bounce.
    Debounce,
    /// First click or expired click: ask renderer to show confirmation dialog.
    PromptRenderer,
    /// Deliberate second click within fallback window: force-hide because renderer is unresponsive.
    FallbackHide,
}

fn decide_console_close_action(now_ms: u64, last_request_ms: &AtomicU64) -> ConsoleCloseAction {
    let previous = last_request_ms.load(Ordering::Acquire);
    let elapsed = if previous != 0 {
        now_ms.saturating_sub(previous)
    } else {
        u64::MAX
    };

    if elapsed < CONSOLE_CLOSE_DEBOUNCE_MS {
        ConsoleCloseAction::Debounce
    } else if elapsed <= CONSOLE_CLOSE_FALLBACK_WINDOW_MS {
        last_request_ms.store(0, Ordering::Release);
        ConsoleCloseAction::FallbackHide
    } else {
        last_request_ms.store(now_ms, Ordering::Release);
        ConsoleCloseAction::PromptRenderer
    }
}

/// Milliseconds since the first call, on a monotonic clock. Never returns `0`,
/// so callers may use `0` as a "no value yet" sentinel in an `AtomicU64`.
fn monotonic_millis() -> u64 {
    static EPOCH: OnceLock<Instant> = OnceLock::new();
    (EPOCH.get_or_init(Instant::now).elapsed().as_millis() as u64).saturating_add(1)
}

/// Is any Exec window frontmost right now?
///
/// Read from the voice-key worker and the overlay poser, both of which need the
/// answer in a context where blocking is not acceptable. Asking the window for
/// it instead (`WebviewWindow::is_focused`) posts a message to the main thread
/// and blocks on the reply, which is what previously let macOS time out the
/// event tap and abort the process.
///
/// Written only from `WindowEvent::Focused`, which the main thread delivers for
/// every Exec window.
static EXEC_FRONTMOST: AtomicBool = AtomicBool::new(false);

/// True while any Exec window owns focus.
///
/// This is the one gate that keeps the global voice keys out of Exec itself:
/// inside the app, voice belongs to the session UI, not to a system-wide hotkey.
pub(crate) fn exec_is_frontmost() -> bool {
    EXEC_FRONTMOST.load(Ordering::Acquire)
}

/// Show the Exec Console control center, optionally navigating after the webview is
/// visible. This is not a session handoff: Exec Console visibility and pill visibility
/// are independent surfaces.
pub(crate) fn show_exec_console_window(app: &AppHandle, page: Option<String>, focus: bool) -> bool {
    let Some(console) = app.get_webview_window("console") else {
        eprintln!("[main] console window missing; cannot show");
        return false;
    };
    if !qa::windows_ready() {
        return true;
    }
    foreground_app_for_window(app);
    let _ = console.show();
    if focus && !qa::isolated() {
        let _ = console.set_focus();
    }
    if let Some(page) = page {
        ipc::emit_all(app, ipc::EV_CONSOLE_NAVIGATE, ipc::ConsoleNavigate { page });
    }
    true
}

/// Show the Exec Console. Audio and session state keep running.
fn show_exec_console_then_collapse_pill(app: &AppHandle) {
    let _ = show_exec_console_window(app, None, true);
}

/// Window lifecycle rules: windows are faces, never processes. Closing any of
/// them just hides it — a running task must survive every ✕ button. Also
/// re-runs the pill's dock-relative math when its display's scale changes
/// (the positioner is stateless by design).
/// TODO(displays): tauri has no display-added/removed event; full multi-
/// display reactivity needs a native observer later.
fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::Focused(focused) = event {
        EXEC_FRONTMOST.store(*focused, Ordering::Release);
    }
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            // A browser popout's ✕ means "put this page back": its webview returns
            // to its workspace pane and the popout is destroyed. The move blocks on
            // main-thread round trips, so it runs off this callback.
            if let Some(label) = browser::popout_tab_label(window.label()) {
                let app = window.app_handle().clone();
                let label = label.to_owned();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Err(error) = browser::return_to_console(&app, &label) {
                        eprintln!("[browser] could not return popout {label}: {error}");
                    }
                });
                return;
            }
            // Exec Console ✕ asks the user before it does anything. The window
            // stays open while the renderer shows the quit confirmation (Astryx
            // AlertDialog): "Quit" invokes quit_exec -> app.exit(0) -> the single
            // RunEvent::Exit teardown; "Cancel" just dismisses it and every task
            // keeps running.
            //
            // The one hazard is a wedged, crashed, or still-booting renderer that
            // never surfaces the dialog, which would make ✕ look dead. A second ✕
            // within CONSOLE_CLOSE_FALLBACK_WINDOW_MS (after a 350ms debounce) is
            // read as "the dialog never appeared" and falls through to the original
            // background hide, which is always safe - so ✕ can never become a dead
            // control.
            if window.label() == "console" {
                let now = monotonic_millis();
                match decide_console_close_action(now, &LAST_CONSOLE_CLOSE_REQUEST_MS) {
                    ConsoleCloseAction::Debounce => {
                        // Accidental rapid double-click bounce: drop without disturbing the dialog.
                        return;
                    }
                    ConsoleCloseAction::PromptRenderer => {
                        // Healthy path: ask renderer to show quit confirmation.
                        let _ =
                            window
                                .app_handle()
                                .emit_to("console", "window:close-requested", ());
                        return;
                    }
                    ConsoleCloseAction::FallbackHide => {
                        // Second deliberate ✕ within fallback window: renderer is unresponsive.
                        // Emit cancellation in case the renderer later recovers, and fall
                        // through to the safe background hide.
                        let _ =
                            window
                                .app_handle()
                                .emit_to("console", "window:close-cancelled", ());
                    }
                }
            }
            let _ = window.hide();
            sync_activation_policy(window.app_handle());
        }
        WindowEvent::Focused(focused) if window.label() == "console" => {
            let app = window.app_handle();
            let payload = serde_json::json!({ "docked": *focused });
            let _ = app.emit_to("console", "dock:changed", payload);
        }
        _ => {}
    }
}

// --- §9 command surface (webview → core) ---------------------------------------------
// All thin: parse → VoiceInputBridge / window op. Voice commands reach the
// bridge per-call through the BridgeSlot - an intent that lands during the
// boot window (or after a failed boot) is dropped with a log (slot.get)
// instead of crashing on unmanaged state. Window commands keep their window
// logic HERE and push only FSM side effects through the bridge.
// `rename_all = "snake_case"` is MANDATORY - the typed TS clients
// passes snake_case keys; the seam was pinned in Phase 0 and silently breaks
// if an arg name converts to camelCase. Voice-host fire-and-forget calls
// return immediate accepted/coalesced/rejected transport status; completion
// still arrives through domain events.

/// Legacy UI/tray wake command. Physical hotkeys use explicit PTT
/// down/up handlers; this remains for click-based surfaces that cannot be
/// held.
#[tauri::command(rename_all = "snake_case")]
async fn wake(
    app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    mode: Option<Mode>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("wake") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(match mode {
        None => WriteAcceptance::Accepted, // undecided key-down; the resolved gesture follows
        Some(Mode::PushToTalk) if voice_microphone_granted(&app).await => session.wake_tap().await,
        Some(Mode::HandsFree) if voice_microphone_granted(&app).await => {
            session.lock_handsfree().await
        }
        Some(_) => WriteAcceptance::Rejected,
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

/// Abort whatever is in flight.
/// Routing: stop microphone capture and return Voice Input Host to idle.
/// Boot-failed special case: with no bridge there is nothing to interrupt, so
/// clear the sticky error instead of dead-ending on an empty slot.
#[tauri::command(rename_all = "snake_case")]
async fn cancel(
    _app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    status: tauri::State<'_, Arc<AppStatus>>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("cancel") else {
        *status.snapshot.lock().unwrap() = Some(AppState::idle());
        *status.error.lock().unwrap() = None;
        return Ok(WriteAcceptance::Accepted);
    };
    Ok(session.cancel_capture().await)
}

/// Enter Mode 2 directly (UI/tray equivalent of the hands-free chord).
/// Routing: Voice Input Host `handsfree_start`, 1:1.
#[tauri::command(rename_all = "snake_case")]
async fn lock_handsfree(
    app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("lock_handsfree") else {
        return Ok(WriteAcceptance::Rejected);
    };
    if !voice_microphone_granted(&app).await {
        return Ok(WriteAcceptance::Rejected);
    }
    Ok(session.lock_handsfree().await)
}

/// Tear the whole session down and park at warm idle.
/// Routing: Voice Input Host `barge_in` + `handsfree_stop`.
#[tauri::command(rename_all = "snake_case")]
async fn end_session(slot: tauri::State<'_, Arc<BridgeSlot>>) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("end_session") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(session.end_session().await)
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
/// Open the workspace. Conversation restoration is handled by Harness Host's
/// thread ledger, so this command does not interpret a conversation id.
#[tauri::command(rename_all = "snake_case")]
async fn expand_session(app: AppHandle, _session_id: String) -> Result<(), String> {
    // Exec Console first, collapse on ack - same zero-gap rule as open_exec_console.
    show_exec_console_then_collapse_pill(&app);
    Ok(())
}

/// Reverse of Flow F: hide the console; the re-broadcast state snapshot makes the
/// state pump re-show the pill if a session is still live.
/// Routing: window logic (hide console) here; the FSM nudge (re-announce the
/// unchanged snapshot) goes through the bridge.
#[tauri::command(rename_all = "snake_case")]
async fn collapse_to_pill(app: AppHandle) -> Result<(), String> {
    if let Some(console) = app.get_webview_window("console") {
        let _ = console.hide();
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
async fn bind_voice_conversation(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    store: tauri::State<'_, Arc<store::Store>>,
    auth: tauri::State<'_, Arc<auth::AuthService>>,
    conversation_id: String,
) -> Result<WriteAcceptance, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let Some(bridge) = slot.get("bind_voice_conversation") else {
        return Ok(WriteAcceptance::Rejected);
    };
    let (realtime_model, realtime_voice) = resolve_voice_model_profile(&store, &user_id)?;
    Ok(bridge
        .bind_conversation(conversation_id, realtime_model, realtime_voice)
        .await)
}

fn resolve_voice_model_profile(
    store: &store::Store,
    user_id: &str,
) -> Result<(Option<String>, Option<String>), String> {
    let env_model = non_empty_env("EXEC_REALTIME_MODEL");
    let env_voice = non_empty_env("EXEC_REALTIME_VOICE");
    let Some(profile) = store.default_model_profile(user_id, "voice")? else {
        return Ok((env_model, env_voice));
    };
    let model = non_empty(profile.model_id).or(env_model);
    let voice = serde_json::from_str::<serde_json::Value>(&profile.params_json)
        .ok()
        .and_then(|value| {
            value
                .get("voice")
                .and_then(|voice| voice.as_str())
                .map(str::to_string)
        })
        .and_then(non_empty)
        .or(env_voice);
    Ok((model, voice))
}

fn non_empty(value: String) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn non_empty_env(key: &str) -> Option<String> {
    std::env::var(key).ok().and_then(non_empty)
}

#[tauri::command(rename_all = "snake_case")]
async fn unbind_voice_conversation(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    conversation_id: String,
) -> Result<WriteAcceptance, String> {
    let Some(bridge) = slot.get("unbind_voice_conversation") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(bridge.unbind_conversation(conversation_id).await)
}

#[tauri::command(rename_all = "snake_case")]
async fn release_voice_input(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<WriteAcceptance, String> {
    let Some(bridge) = slot.get("release_voice_input") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(bridge.release_voice().await)
}

/// Toggle microphone privacy at the exec-audiod boundary.
#[tauri::command(rename_all = "snake_case")]
async fn set_voice_muted(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    muted: bool,
) -> Result<WriteAcceptance, String> {
    let Some(bridge) = slot.get("set_voice_muted") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(bridge.set_voice_muted(muted).await)
}

/// Retry the current voice connection without restarting Exec or losing text work.
#[tauri::command(rename_all = "snake_case")]
async fn retry_voice(slot: tauri::State<'_, Arc<BridgeSlot>>) -> Result<WriteAcceptance, String> {
    let Some(bridge) = slot.get("retry_voice") else {
        return Ok(WriteAcceptance::Rejected);
    };
    Ok(bridge.retry_voice().await)
}

/// Return one finite direct macOS permission snapshot for first paint.
#[tauri::command(rename_all = "snake_case")]
async fn permission_status() -> permissions::PermissionSnapshot {
    tauri::async_runtime::spawn_blocking(permissions::snapshot)
        .await
        .unwrap_or_else(|_| permissions::PermissionSnapshot::unknown())
}

/// Request setup for exactly one permission after a person clicks its control.
#[tauri::command(rename_all = "snake_case")]
async fn request_permission_setup(
    permission: permissions::PermissionKind,
) -> Result<permissions::PermissionSnapshot, reliability::ServiceError> {
    tauri::async_runtime::spawn_blocking(move || permissions::request_setup(permission))
        .await
        .map_err(|_| reliability::ServiceError::internal())?
}

/// Pull the current board + any sticky error. Every webview calls this once on
/// mount because tauri never replays events: a broadcast that fired before the
/// window's listeners registered (notably a fast Voice Input Host boot failure, which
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
    let muted = slot
        .bridge
        .lock()
        .unwrap()
        .as_ref()
        .map(|bridge| bridge.voice_muted())
        .unwrap_or(false);
    InitialState {
        state,
        error: status.error.lock().unwrap().clone(),
        muted,
    }
}

#[tauri::command(rename_all = "snake_case")]
fn get_service_health(
    supervisor: tauri::State<'_, Arc<daemon_supervisor::DaemonSupervisor>>,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Vec<ServiceHealth> {
    let (state, message, retryable) = supervisor.health();
    let core = ServiceHealth {
        service: "core",
        state,
        message,
        retryable,
    };
    if !VOICE_INPUT_ENABLED {
        return vec![core];
    }
    match slot.bridge.lock().unwrap().as_ref() {
        Some(bridge) => {
            let info = bridge.ready_info();
            vec![
                core,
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
        None => vec![core],
    }
}

#[tauri::command(rename_all = "snake_case")]
async fn restart_core_service(
    supervisor: tauri::State<'_, Arc<daemon_supervisor::DaemonSupervisor>>,
) -> Result<(), ServiceError> {
    let supervisor = supervisor.inner().clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.restart())
        .await
        .map_err(|_| ServiceError::new("internal", "Exec could not restart.", true))?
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

/// Reset the console close request tracker when the renderer explicitly acknowledges
/// or dismisses the quit confirmation dialog.
#[tauri::command]
fn cancel_console_close() {
    LAST_CONSOLE_CLOSE_REQUEST_MS.store(0, Ordering::Release);
}

#[cfg(test)]
mod reliability_tests {
    use super::{BridgeSlot, VOICE_INPUT_RETRY_BACKOFF, VOICE_INPUT_START_ATTEMPTS};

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
        assert_eq!(VOICE_INPUT_START_ATTEMPTS, 3);
        assert_eq!(
            VOICE_INPUT_RETRY_BACKOFF.len(),
            (VOICE_INPUT_START_ATTEMPTS - 1) as usize
        );
        assert!(VOICE_INPUT_RETRY_BACKOFF
            .windows(2)
            .all(|window| window[0] <= window[1]));
    }

    #[test]
    fn console_close_debounce_and_fallback_lifecycle() {
        use super::{
            decide_console_close_action, ConsoleCloseAction, CONSOLE_CLOSE_DEBOUNCE_MS,
            CONSOLE_CLOSE_FALLBACK_WINDOW_MS,
        };
        use std::sync::atomic::{AtomicU64, Ordering};

        let last_request = AtomicU64::new(0);

        // 1. First click: prompts renderer and records timestamp.
        assert_eq!(
            decide_console_close_action(10_000, &last_request),
            ConsoleCloseAction::PromptRenderer
        );
        assert_eq!(last_request.load(Ordering::Acquire), 10_000);

        // 2. Accidental double-click (< debounce ms): debounced and does not overwrite timestamp.
        assert_eq!(
            decide_console_close_action(10_000 + CONSOLE_CLOSE_DEBOUNCE_MS - 50, &last_request),
            ConsoleCloseAction::Debounce
        );
        assert_eq!(last_request.load(Ordering::Acquire), 10_000);

        // 3. User cancels dialog from frontend: resets marker.
        last_request.store(0, Ordering::Release);

        // 4. Click after cancellation: treated as a fresh prompt.
        assert_eq!(
            decide_console_close_action(10_500, &last_request),
            ConsoleCloseAction::PromptRenderer
        );
        assert_eq!(last_request.load(Ordering::Acquire), 10_500);

        // 5. Deliberate second click within fallback window (e.g. 1500ms later): triggers fallback hide and resets marker.
        assert_eq!(
            decide_console_close_action(12_000, &last_request),
            ConsoleCloseAction::FallbackHide
        );
        assert_eq!(last_request.load(Ordering::Acquire), 0);

        // 6. Next click after fallback: acts as fresh prompt again.
        assert_eq!(
            decide_console_close_action(20_000, &last_request),
            ConsoleCloseAction::PromptRenderer
        );
        assert_eq!(last_request.load(Ordering::Acquire), 20_000);

        // 7. Click after fallback window has expired (> 3000ms): treated as fresh prompt, updating timestamp.
        assert_eq!(
            decide_console_close_action(
                20_000 + CONSOLE_CLOSE_FALLBACK_WINDOW_MS + 500,
                &last_request
            ),
            ConsoleCloseAction::PromptRenderer
        );
        assert_eq!(
            last_request.load(Ordering::Acquire),
            20_000 + CONSOLE_CLOSE_FALLBACK_WINDOW_MS + 500
        );
    }
}
