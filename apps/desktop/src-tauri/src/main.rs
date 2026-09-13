//! Composition root — the only file that knows every module. This IS the
//! architecture diagram: one voice host and one coding host.
//!
//! ```text
//!   right Option key ───────┐                               ┌→ overlay (the pill)
//!   tray menu ──────────────┼→ VoiceInputBridge ───────────┤   show/hide/resize
//!   webview invokes ────────┘   ⇄ Voice Input Host          ├→ console    (on demand)
//!                               │ AppState watch channel
//!                               ▼
//!     audio: execd (the Voice Input Host engine) - the bridge forwards `audio:level`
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

mod agent_sessions;
mod auth;
mod bounded_command;
mod cloud_api;
mod context;
mod diagnostics;
mod doc;
mod exec;
mod fs;
mod git;
// Modifier-only summon source: macOS right Option key.
mod harness_host;
mod hotkey;
mod instance_lock;
mod login_env;
mod loops;
mod notifications;
// Shared bounded NDJSON writer for supervised child processes.
mod ipc;
mod ndjson;
mod operation;
mod overlay;
// macOS privacy-grant deep links + screen-grant detection.
mod permissions;
mod pty;
pub mod reliability;
mod repository_operations;
mod review;
mod storage;
#[cfg(target_os = "windows")]
mod windows_shell;
mod workspace_paths;
// Host↔Voice Input Host seam: NDJSON protocol + the bridge process manager.
mod startup;
mod state;
mod store;
mod tasks;
mod terminal_agents;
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

    tauri::Builder::default()
        .manage(document_registry)
        // Serves document bytes from an open descriptor, addressed only by an
        // opaque capability. See src/doc/protocol.rs.
        .register_uri_scheme_protocol(doc::protocol::SCHEME, move |_app, request| {
            doc::protocol::handle(&registry_for_protocol, &request)
        })
        // Autostart via launch agent; actual enable/disable is a console setting later.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .menu(build_app_menu)
        .on_menu_event(handle_app_menu_event)
        .invoke_handler(tauri::generate_handler![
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
            resize_for,
            permission_status,
            request_permission_setup,
            get_state,
            get_service_health,
            restart_core_service,
            restart_exec,
            quit_exec,
            cancel_console_close,
            startup::get_startup_state,
            startup::retry_startup,
            startup::quit_startup,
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
            auth::sync_clerk_session,
            auth::clear_clerk_session,
            auth::get_clerk_client_token,
            auth::save_clerk_client_token,
            auth::clear_clerk_client_token,
            auth::clerk_oauth_callback_url,
            auth::take_clerk_oauth_callback,
            auth::clerk_fapi_request,
            cloud_api::organizations::organization_bootstrap,
            cloud_api::organizations::organization_list,
            cloud_api::organizations::organization_create,
            cloud_api::organizations::organization_get,
            cloud_api::organizations::organization_update,
            cloud_api::organizations::organization_archive,
            cloud_api::organizations::organization_members_list,
            cloud_api::organizations::organization_member_update,
            cloud_api::organizations::organization_member_remove,
            cloud_api::organizations::organization_invitations_list,
            cloud_api::organizations::organization_invite,
            cloud_api::organizations::organization_invitation_revoke,
            cloud_api::organizations::organization_domains_list,
            cloud_api::organizations::organization_mutation_get,
            cloud_api::organizations::organization_usage_get,
            cloud_api::plans::plan_list,
            cloud_api::plans::plan_get,
            cloud_api::plans::plan_create,
            cloud_api::plans::plan_add_comment,
            cloud_api::plans::plan_set_comment_state,
            cloud_api::plans::plan_set_priority,
            cloud_api::plans::plan_start_ai_review,
            cloud_api::loops::cloud_loop_list,
            cloud_api::loops::cloud_loop_get,
            cloud_api::loops::cloud_loop_runs,
            loops::commands::exec_list_loops,
            loops::commands::exec_get_loop,
            loops::commands::exec_create_loop,
            loops::commands::exec_update_loop,
            loops::commands::exec_delete_loop,
            loops::commands::exec_list_loop_runs,
            loops::commands::exec_start_loop_run,
            loops::commands::exec_stop_loop_run,
            loops::commands::exec_retry_loop_run,
            loops::commands::exec_retry_loop_sync,
            loops::commands::exec_open_loop_run,
            loops::commands::exec_read_loop_run_report,
            loops::commands::exec_acknowledge_loop_attention,
            loops::commands::exec_loop_diagnostics,
            loops::commands::exec_list_loop_workspaces,
            notifications::commands::exec_list_notifications,
            notifications::commands::exec_notification_summary,
            notifications::commands::exec_mark_notifications_read,
            notifications::commands::exec_dismiss_notification,
            notifications::commands::exec_reconcile_notifications,
            review::review_start_plan_batch,
            review::review_start_workspace_batch,
            review::review_list_workspace_batches,
            review::review_workspace_comments,
            review::review_current_tree,
            review::review_workspace_finding_view,
            review::review_operation_status,
            review::review_stop_run,
            review::review_stop_batch,
            review::review_reconcile,
            review::review_consented_providers,
            review::review_grant_provider_consent,
            review::review_revoke_provider_consent,
            review::review_secret_shaped_paths,
            exec::exec_scaffold_repo,
            exec::exec_bind_plan_worktree,
            exec::exec_get_plan_implementation_worktree,
            exec::exec_claim_plan_implementation_worktree,
            exec::exec_release_unusable_plan_implementation_worktree,
            exec::exec_list_plan_worktree_bindings,
            exec::exec_recover_plan_worktree_bindings,
            exec::exec_scan_worktree_plans,
            exec::exec_plan_content_drift,
            exec::exec_plan_git_propagation,
            exec::exec_read_plan,
            exec::exec_write_plan,
            exec::exec_write_plan_notes,
            exec::exec_materialize_plan_implementation_snapshot,
            exec::current_task::exec_prepare_current_task,
            exec::current_task::exec_read_current_task,
            exec::exec_publish,
            exec::exec_reindex,
            exec::exec_plan_base_drift,
            exec::exec_ingest,
            exec::exec_ingest_ai_review,
            exec::exec_prepare_ai_review,
            exec::exec_read_ai_proposal,
            storage::storage_usage,
            storage::storage_reclaim,
            harness_host::runtime::harness_inventory,
            harness_host::runtime::harness_models,
            harness_host::runtime::plan_harness_models,
            harness_host::runtime::harness_transcript_integrity,
            harness_host::runtime::harness_set_enabled,
            harness_host::runtime::harness_set_executable_path,
            harness_host::runtime::harness_open_configuration,
            harness_host::runtime::harness_set_api_key,
            harness_host::runtime::harness_start_sign_in,
            harness_host::runtime::harness_session_create,
            harness_host::runtime::plan_harness_session_create,
            harness_host::runtime::plan_harness_session_send,
            harness_host::runtime::plan_harness_session_interrupt,
            harness_host::runtime::plan_harness_session_close,
            harness_host::runtime::document_harness_session_create,
            harness_host::runtime::document_harness_session_send,
            harness_host::runtime::document_harness_session_close,
            harness_host::runtime::harness_session_resume,
            harness_host::runtime::harness_session_send,
            harness_host::runtime::harness_session_interrupt,
            harness_host::runtime::harness_session_close,
            harness_host::runtime::harness_session_invoke_command,
            harness_host::runtime::harness_session_respond,
            harness_host::runtime::harness_conversation_snapshot,
            harness_host::runtime::harness_item_content_blocks,
            harness_host::runtime::harness_item_artifacts,
            harness_host::runtime::harness_artifact_read_range,
            harness_host::runtime::harness_artifact_save_copy,
            harness_host::runtime::harness_artifact_open_local,
            harness_host::runtime::harness_thread_conversation_page,
            harness_host::runtime::harness_conversation_rename,
            harness_host::runtime::harness_thread_current_conversations,
            harness_host::runtime::harness_conversation_open,
            harness_host::runtime::harness_thread_restore,
            store::load_workspace,
            store::delete_repository,
            store::collection_repository_sharing_statuses,
            store::collection_enable_repository_sharing,
            store::collection_disable_repository_sharing,
            tasks::load_tasks,
            workspace_paths::get_repository_defaults,
            doc::open_document,
            doc::close_document,
            fs::pick_folder,
            fs::read_dir,
            fs::get_file_metadata,
            fs::read_file,
            fs::create_markdown_file,
            fs::rename_markdown_file,
            fs::restore_markdown_file,
            fs::read_file_range,
            fs::search_large_file,
            fs::write_file,
            fs::reveal_path,
            fs::create_workspace_entry,
            fs::rename_workspace_entry,
            fs::copy_workspace_entry,
            fs::trash_workspace_entry,
            fs::reveal_workspace_entry,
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
            tasks::archive_task_conversation,
            pty::pty_create,
            pty::pty_create_agent,
            pty::pty_write,
            pty::pty_write_agent_prompt,
            pty::pty_resize,
            pty::pty_close,
            pty::pty_close_thread,
            terminal_agents::terminal_agent_catalog,
            terminal_agents::terminal_agent_refresh,
            terminal_agents::terminal_agent_test_draft,
            terminal_agents::terminal_agent_save,
            terminal_agents::terminal_agent_remove,
            terminal_agents::terminal_agent_set_enabled,
            terminal_agents::terminal_agent_set_executable,
            agent_sessions::agent_session_catalog_page,
            agent_sessions::agent_session_catalog_refresh,
            agent_sessions::coding_harness_usage_report,
            agent_sessions::agent_session_resume,
            agent_sessions::agent_session_continue,
            pty::pty_create_agent_session
        ])
        .on_window_event(handle_window_event)
        .setup(move |app| {
            app.manage(fatal_recorder.clone());
            app.manage(sentinel_context_for_setup.clone());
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
                if let Some(runtime) =
                    app_handle.try_state::<Arc<harness_host::runtime::HarnessHostRuntime>>()
                {
                    runtime.shutdown();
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
                // Every SQLite writer above is now quiesced (operations
                // cancelled, harness runtime and bridge shut down), so this is
                // the safe moment to collapse the write-ahead log. It is bounded
                // and best-effort: a clean quit truncates `-wal`/`-shm` instead
                // of leaving them for the next launch to recover.
                if let Some(store) = app_handle.try_state::<Arc<store::Store>>() {
                    store.checkpoint_wal_for_shutdown();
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

    // PTY manager: one map of live shell and Terminal agent processes.
    app.manage(pty::PtyManager::new());

    // Terminal agent catalog, detection cache, and launch resolution.
    app.manage(terminal_agents::TerminalAgentService::new());

    // Agent sessions: the provider index, its per-repository snapshots, and the
    // Terminal resume tickets only native code can redeem. Process memory only;
    // a restart rebuilds it from the provider files, which are authoritative.
    app.manage(agent_sessions::AgentSessionService::new());
    app.manage(agent_sessions::usage::CodingHarnessUsageService::new());

    // The login-shell environment is deliberately NOT warmed here. Capturing it
    // runs the person's profile and retains whatever that profile exports,
    // secrets included, for the life of the process. Paying that on every Exec
    // launch, for everyone, before anybody has elected to use a Terminal agent,
    // is not a trade this application gets to make on their behalf.
    //
    // It is captured lazily by the three actions that genuinely need it:
    // launching a Terminal agent, testing a draft, and the explicit background
    // refresh behind a Terminal agent surface. See `login_env`.

    // Long user-owned repository operations live only for this desktop process.
    // The manager is intentionally in-memory: closing an operation cancels it,
    // and app exit never leaves resumable/background work behind.
    app.manage(operation::OperationManager::default());

    // One process owns every writable local-data subsystem. Hold the operating
    // system lock for the app lifetime before SQLite or artifact startup can
    // inspect or mutate the shared root.
    let data_root = app.path().app_data_dir()?;
    let instance_lock = instance_lock::InstanceLock::acquire(&data_root)?;
    app.manage(instance_lock);
    let task_service = Arc::new(
        tasks::TaskService::new(
            workspace_paths::PrivateRoots::from_app_data(&data_root).work_scopes,
        )
        .map_err(std::io::Error::other)?,
    );
    app.manage(task_service.clone());

    // Rust owns the local workspace database. Existing stores migrate on a
    // dedicated blocking thread behind the startup window. New and current
    // stores retain the fast synchronous path and never flash upgrade UI.
    let database_path = data_root.join("exec.db");
    if store::Store::requires_upgrade(&database_path)? {
        let coordinator = Arc::new(startup::StartupCoordinator::new(database_path));
        app.manage(coordinator.clone());
        create_configured_window(app.handle(), "startup")?;
        if let Some(window) = app.get_webview_window("startup") {
            foreground_app_for_window(app.handle());
            let _ = window.show();
            let _ = window.set_focus();
        }
        begin_storage_upgrade(app.handle().clone(), coordinator);
        return Ok(());
    }

    let workspace_store = Arc::new(store::Store::open(&database_path)?);
    if let Err(error) = workspace_store.recover_interrupted_archives() {
        eprintln!("[archive] interrupted archive recovery skipped: {error}");
    }
    let artifact_root = workspace_paths::private_roots(app.handle())
        .map_err(|_| "Exec could not prepare its local output folder.")?
        .conversations;
    if let Err(error) = task_service.reconcile_orphans(&workspace_store) {
        eprintln!("[tasks] orphan reconciliation skipped: {error}");
    }
    app.manage(workspace_store.clone());
    let diagnostics = app
        .try_state::<Arc<FatalRecorder>>()
        .map(|recorder| {
            (
                recorder.event_directory(),
                recorder.build_channel().to_owned(),
            )
        })
        .unwrap_or((None, "development".into()));
    app.manage(Arc::new(harness_host::runtime::HarnessHostRuntime::new(
        workspace_store,
        artifact_root,
        diagnostics.0,
        diagnostics.1,
    )));

    finish_application_setup(app.handle(), slot)
}

/// Complete ordinary application wiring only after local storage is current.
/// Hidden webviews are created here, so none can issue a database command while
/// a migration transaction is still running.
fn finish_application_setup(
    app: &AppHandle,
    slot: Arc<BridgeSlot>,
) -> Result<(), Box<dyn std::error::Error>> {
    // Clerk owns sign-in and refresh in the webview. Native services receive
    // only the current short-lived token through the explicit IPC bridge. Its
    // state must exist before the deferred webviews are created because a
    // returning-user page can request restoration immediately on mount.
    let auth_service = auth::AuthService::new();
    if !app.manage(auth_service.clone()) {
        return Err("authentication state was already initialized".into());
    }
    // The one owner of AI review lifecycle. It exists before any webview does,
    // so a review admitted in a previous process is reconcilable without a
    // surface being mounted first.
    if let (Some(store), Some(runtime)) = (
        app.try_state::<Arc<store::Store>>(),
        app.try_state::<Arc<harness_host::runtime::HarnessHostRuntime>>(),
    ) {
        review::register(app, store.inner().clone(), runtime.inner().clone());
    }
    // One managed, bounded cloud connection for every desktop-to-API request.
    // The base URL is validated once here so no request path re-trusts it.
    match cloud_api::CloudApiClient::from_environment() {
        Ok(client) => {
            if !app.manage(Arc::new(client)) {
                return Err("cloud API state was already initialized".into());
            }
        }
        Err(error) => {
            // Organization features report a safe unavailable state instead of
            // silently falling back to an unvalidated endpoint.
            eprintln!("[cloud] Exec API is not configured: {error}");
        }
    }
    for label in ["overlay", "console", "auth"] {
        create_configured_window(app, label)?;
    }
    if let (Some(store), Some(runtime), Ok(visible), Ok(private)) = (
        app.try_state::<Arc<store::Store>>(),
        app.try_state::<Arc<harness_host::runtime::HarnessHostRuntime>>(),
        workspace_paths::visible_roots(app),
        workspace_paths::private_roots(app),
    ) {
        let store = store.inner().clone();
        store::backup::spawn_scheduled_backup(
            store.clone(),
            private.backups.clone(),
            runtime.inner().clone(),
        );
        store::lifecycle::spawn_retention(store.clone(), private.conversations.clone());
        storage::reconciler::spawn(store, visible, private);
    }
    // Loops run in the background from here on. Starting is non-blocking and
    // does nothing at all while signed out, so a person who never opens Loops
    // pays a timer and one indexed query for it.
    loops::start(app.clone());
    let callback_app = app.clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            if let Err(error) = auth::browser::receive_callback(&callback_app, &url) {
                eprintln!("[auth] ignored browser callback: {error}");
            }
        }
    });
    if let Some(urls) = app.deep_link().get_current()? {
        for url in urls {
            if let Err(error) = auth::browser::receive_callback(app, &url) {
                eprintln!("[auth] ignored startup browser callback: {error}");
            }
        }
    }
    auth::browser::start_development_listener(app.clone())?;

    // 2. Overlay window: frosted material + NSPanel stub, then park the
    //    hidden pill at its dormant spot so the first show never jumps.
    let overlay_win = app
        .get_webview_window("overlay")
        .expect("overlay window missing from tauri.conf.json");
    overlay::setup_overlay_window(&overlay_win);
    overlay::position_overlay(&overlay_win, "dormant");

    // 4. Tray status item. Before Voice Input Host: the tray is the
    //    app's only permanent presence and must appear instantly.
    build_tray(app, slot.clone())?;

    // macOS grants are app-wide facts, not Voice Input state. Start the
    // non-prompting monitor before the optional Voice branch so Settings works
    // while every permission-consuming feature is disabled or unavailable.
    permissions::spawn_monitor(app.clone());

    // 5. Voice Input Host. It is booted on a background task so a slow or
    //    wedged handshake never blocks the tray or hotkey above. No audio
    //    engine is built host-side: execd owns the microphone, and the bridge's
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

    // Clerk restores any existing browser session after the auth window loads.
    // Its session bridge then opens the console and hides this window.
    show_auth_window(app);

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

pub(crate) fn begin_storage_upgrade(app: AppHandle, coordinator: Arc<startup::StartupCoordinator>) {
    if !coordinator.begin() {
        return;
    }
    let database_path = coordinator.database_path();
    let cancelled = coordinator.cancellation();
    let progress_app = app.clone();
    let progress_coordinator = coordinator.clone();
    let progress = Arc::new(move |phase| {
        progress_coordinator.phase(&progress_app, phase);
    });
    let control = store::migrations::MigrationControl::new(cancelled, progress);
    let artifact_root = match workspace_paths::private_roots(&app) {
        Ok(roots) => roots.conversations,
        Err(error) => {
            eprintln!("[startup] local output root is unavailable: {error:?}");
            app.exit(1);
            return;
        }
    };

    tauri::async_runtime::spawn(async move {
        let result = tauri::async_runtime::spawn_blocking(move || {
            store::Store::open_controlled(&database_path, &control)
        })
        .await;

        match result {
            Ok(Ok(store)) => {
                coordinator.finish_attempt();
                if coordinator.should_quit() {
                    drop(store);
                    app.exit(0);
                    return;
                }
                let store = Arc::new(store);
                if !app.manage(store.clone()) {
                    eprintln!("[startup] local storage state was already initialized");
                    app.exit(1);
                    return;
                }
                let diagnostics = app
                    .try_state::<Arc<FatalRecorder>>()
                    .map(|recorder| {
                        (
                            recorder.event_directory(),
                            recorder.build_channel().to_owned(),
                        )
                    })
                    .unwrap_or((None, "development".into()));
                if !app.manage(Arc::new(harness_host::runtime::HarnessHostRuntime::new(
                    store,
                    artifact_root,
                    diagnostics.0,
                    diagnostics.1,
                ))) {
                    eprintln!("[startup] coding runtime state was already initialized");
                    app.exit(1);
                    return;
                }
                let finish_app = app.clone();
                let finish_coordinator = coordinator.clone();
                let _ = app.run_on_main_thread(move || {
                    let slot = finish_app.state::<Arc<BridgeSlot>>().inner().clone();
                    match finish_application_setup(&finish_app, slot) {
                        Ok(()) => {
                            if let Some(window) = finish_app.get_webview_window("startup") {
                                let _ = window.hide();
                            }
                        }
                        Err(error) => {
                            eprintln!("[startup] application initialization failed: {error}");
                            finish_coordinator.finish_attempt();
                            finish_app.exit(1);
                        }
                    }
                });
            }
            Ok(Err(error)) => {
                eprintln!("[startup] storage upgrade failed: {}", error.diagnostic());
                coordinator.finish_attempt();
                if coordinator.should_quit() {
                    app.exit(0);
                } else {
                    coordinator.fail(&app, &error);
                }
            }
            Err(error) => {
                eprintln!("[startup] storage upgrade worker failed: {error}");
                coordinator.finish_attempt();
                app.exit(1);
            }
        }
    });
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
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    let _ = app.show();
}

#[cfg(not(target_os = "macos"))]
fn foreground_app_for_window(_app: &AppHandle) {}

#[cfg(target_os = "macos")]
fn sync_activation_policy(app: &AppHandle) {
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
    // starts; broadcast the Error snapshot and pose the overlay by hand —
    // the exact two things the pump would have done.
    ipc::emit_all(app, ipc::EV_STATE_CHANGED, snap.clone());
    apply_overlay_for_state(app, &snap);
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
            show_pill_for_voice(&app, "ptt_capture", "ptt_down");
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
            show_pill_for_voice(&app, "handsfree_locked", "handsfree_start");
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
            apply_overlay_for_state(&app, &snap);
            // Err = the bridge dropped, which only happens at shutdown.
            if rx.changed().await.is_err() {
                break;
            }
        }
    });
}

// No level pump here: mic loudness (`audio:level`) is emitted by the bridge's
// reader thread straight from Voice Input Host `level` frames. execd owns the
// microphone and the desktop host never opens a capture stream.

// --- window management helpers ------------------------------------------------------

/// One FSM snapshot → one overlay pose. Background hides immediately; Idle is
/// debounced because Voice Input Host can briefly report idle between voice
/// sub-states. Every live state shows the pill sized for that face.
fn apply_overlay_for_state(app: &AppHandle, snap: &AppState) {
    let Some(win) = app.get_webview_window("overlay") else {
        return; // window torn down at shutdown; nothing to pose
    };
    // The focused Exec Console owns the voice surface. Showing the overlay even for one
    // frame can steal macOS focus, emit docked=false, and make the in-Exec Console panel
    // slide away before focus returns. Suppress the native overlay at source;
    // a webview-level hidden attribute is too late to prevent focus theft.
    //
    // Read the cached flag rather than asking the window: `is_focused()` blocks
    // on a main-thread round-trip, and this runs on paths that must not stall.
    if exec_is_frontmost() {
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
            overlay::resize_overlay(&win, &state_name(other));
            if !win.is_visible().unwrap_or(false) {
                eprintln!("[surface] pill show reason=state:{}", state_name(other));
                let _ = win.show();
            }
        }
    }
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

fn decide_console_close_action(
    now_ms: u64,
    last_request_ms: &AtomicU64,
) -> ConsoleCloseAction {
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
    let Some(pill) = app.get_webview_window("overlay") else {
        return;
    };
    // Hotkeys call this eager path before Voice Input Host broadcasts its next state.
    // If Exec owns focus, showing the native overlay here steals focus before
    // apply_overlay_for_state's guard can run and makes the docked panel slide.
    if exec_is_frontmost() {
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

/// Window lifecycle rules: windows are faces, never processes. Closing any of
/// them just hides it — a running task must survive every ✕ button. Also
/// re-runs the pill's dock-relative math when its display's scale changes
/// (the positioner is stateless by design).
/// TODO(displays): tauri has no display-added/removed event; full multi-
/// display reactivity needs a native observer later.
fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    // Keep the frontmost flag current for every Exec window the user actually
    // works in, not just the console: auth and startup are Exec too.
    //
    // The overlay is deliberately excluded. It is the voice surface itself, so
    // treating it as "the user is in Exec" would suppress the very hotkeys it
    // exists to serve. Excluding it also removes any dependence on the order of
    // resign/become focus events between it and the console.
    //
    // This runs before the match so no later arm can shadow it.
    if let WindowEvent::Focused(focused) = event {
        if window.label() != "overlay" {
            EXEC_FRONTMOST.store(*focused, Ordering::Release);
        }
    }
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            if window.label() == "startup" {
                if let Some(coordinator) = window
                    .app_handle()
                    .try_state::<Arc<startup::StartupCoordinator>>()
                {
                    coordinator.request_quit(window.app_handle());
                } else {
                    window.app_handle().exit(0);
                }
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
                        let _ = window
                            .app_handle()
                            .emit_to("console", "window:close-requested", ());
                        return;
                    }
                    ConsoleCloseAction::FallbackHide => {
                        // Second deliberate ✕ within fallback window: renderer is unresponsive.
                        // Emit cancellation in case the renderer later recovers, and fall
                        // through to the safe background hide.
                        let _ = window
                            .app_handle()
                            .emit_to("console", "window:close-cancelled", ());
                    }
                }
            }
            let _ = window.hide();
            // Fallback hide: keep the tray/hotkey daemon running and leave the
            // pill hidden until the next summon. If the console was currently
            // hiding a live/error face, re-announce the board so the pill comes
            // back immediately.
            if window.label() == "console" {
                let app = window.app_handle();
                if let Some(session) = app
                    .try_state::<Arc<BridgeSlot>>()
                    .and_then(|slot| slot.get("console close"))
                {
                    if state_needs_pill(session.state_rx().borrow().state) {
                        let snapshot = session.state_rx().borrow().clone();
                        apply_overlay_for_state(app, &snapshot);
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
        // Exec Console focus decides which voice surface is in play. On focus the
        // floating pill retires, because voice inside Exec belongs to the session
        // UI; on blur the pill returns as the global voice entry point and is
        // re-posed for its FSM state so a live/error face is never stranded.
        //
        // The console composer deliberately does NOT follow this signal. It is
        // part of the workspace and stays visible whether or not Exec has focus,
        // so a half-typed task survives a trip to the browser.
        WindowEvent::Focused(focused) if window.label() == "console" => {
            let app = window.app_handle();
            // Broadcast focus; the overlay pill is the consumer that hides/returns.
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
// All thin: parse → VoiceInputBridge / window op. Voice commands reach the
// bridge per-call through the BridgeSlot - an intent that lands during the
// boot window (or after a failed boot) is dropped with a log (slot.get)
// instead of crashing on unmanaged state. Window commands keep their window
// logic HERE and push only FSM side effects through the bridge.
// `rename_all = "snake_case"` is MANDATORY — the TS side (ui/shared/ipc.ts)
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

/// Abort whatever is in flight (escape hatch on every overlay face).
/// Routing: stop microphone capture and return Voice Input Host to idle.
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

/// Toggle microphone privacy at the execd boundary.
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

/// §9 resize handshake: the overlay webview asks the core to resize its own
/// window so the native frame and the CSS transition animate together.
/// Routing: window-only — pure overlay geometry; no bridge involvement.
#[tauri::command(rename_all = "snake_case")]
fn resize_for(app: AppHandle, state: String) {
    if let Some(win) = app.get_webview_window("overlay") {
        overlay::resize_overlay(&win, &state);
    }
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
fn get_service_health(slot: tauri::State<'_, Arc<BridgeSlot>>) -> Vec<ServiceHealth> {
    if !VOICE_INPUT_ENABLED {
        return vec![ServiceHealth {
            service: "core",
            state: "healthy",
            message: "Exec is ready.".into(),
            retryable: false,
        }];
    }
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
    if !VOICE_INPUT_ENABLED {
        return Ok(());
    }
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
    spawn_voice_input_service(app, owned_slot);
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

/// Reset the console close request tracker when the renderer explicitly acknowledges
/// or dismisses the quit confirmation dialog.
#[tauri::command]
fn cancel_console_close() {
    LAST_CONSOLE_CLOSE_REQUEST_MS.store(0, Ordering::Release);
}

// --- memory console commands (feature spec T14) ------------------------------------
// These are Voice Input Host memory messages, not coding prompts. Results arrive
// back as `memory:result` / `memory:stats` events via the normal
// ipc.emit_all() mechanism the bridge already uses.

/// Ask Voice Input Host to search memory and emit a `memory:result` event with
/// the bounded hit list. The `query` field is freetext; `kind` optionally
/// restricts to one MemoryKind ('fact', 'episode', etc.).
#[tauri::command(rename_all = "snake_case")]
async fn memory_search(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    query: String,
    kind: Option<String>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_search") else {
        return Err("Voice Input Host is not ready".into());
    };
    Ok(session.memory_search(query, kind).await)
}

/// Ask Voice Input Host to fetch one full memory node by id and emit a
/// `memory:item` event.
#[tauri::command(rename_all = "snake_case")]
async fn memory_get(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_get") else {
        return Err("Voice Input Host is not ready".into());
    };
    Ok(session.memory_get(id).await)
}

/// Ask Voice Input Host to list full memory nodes and emit a `memory:list` event.
#[tauri::command(rename_all = "snake_case")]
async fn memory_list(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    filters: Option<serde_json::Value>,
    limit: Option<u32>,
    cursor: Option<String>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_list") else {
        return Err("Voice Input Host is not ready".into());
    };
    Ok(session.memory_list(filters, limit, cursor).await)
}

/// Ask Voice Input Host to create one memory node and emit a `memory:item` event.
#[tauri::command(rename_all = "snake_case")]
async fn memory_create(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    node: serde_json::Value,
    edges: Option<Vec<serde_json::Value>>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_create") else {
        return Err("Voice Input Host is not ready".into());
    };
    Ok(session.memory_create(node, edges.unwrap_or_default()).await)
}

/// Ask Voice Input Host to patch one memory node and emit a `memory:item` event.
#[tauri::command(rename_all = "snake_case")]
async fn memory_update(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
    patch: serde_json::Value,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_update") else {
        return Err("Voice Input Host is not ready".into());
    };
    Ok(session.memory_update(id, patch).await)
}

/// Ask Voice Input Host to delete one memory node and emit `memory:changed`.
#[tauri::command(rename_all = "snake_case")]
async fn memory_delete(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_delete") else {
        return Err("Voice Input Host is not ready".into());
    };
    Ok(session.memory_delete(id).await)
}

/// Ask Voice Input Host to set or clear one memory node's pinned marker.
#[tauri::command(rename_all = "snake_case")]
async fn memory_pin(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
    pinned: bool,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_pin") else {
        return Err("Voice Input Host is not ready".into());
    };
    Ok(session.memory_pin(id, pinned).await)
}

/// Ask Voice Input Host to forget one memory node by id and emit a
/// `memory:changed` event after acknowledgement.
#[tauri::command(rename_all = "snake_case")]
async fn memory_forget(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    id: String,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_forget") else {
        return Err("Voice Input Host is not ready".into());
    };
    Ok(session.memory_forget(id).await)
}

/// Ask Voice Input Host to return execm resource stats via a `memory:stats` event.
#[tauri::command(rename_all = "snake_case")]
async fn memory_get_stats(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<WriteAcceptance, String> {
    let Some(session) = slot.get("memory_get_stats") else {
        return Err("Voice Input Host is not ready".into());
    };
    Ok(session.memory_get_stats().await)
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
