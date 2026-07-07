//! Composition root — the only file that knows every module. This IS the
//! architecture diagram (report §5, §11.2), "one brain, one contract":
//!
//! ```text
//!   ⌥Space (global hotkey) ─┐                               ┌→ overlay (the pill)
//!   tray menu ──────────────┼→ SidecarBridge (sidecar/) ────┤   show/hide/resize
//!   webview invokes (×13) ──┘   ⇄ tsx src/sidecar/main.ts   ├→ hub    (on demand)
//!                               │ AppState watch channel    └→ toast  (8 s peek)
//!                               ▼
//!     audio: voxd (the TS core's own engine) — the bridge forwards `audio:level`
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
//! "which app is in front?" helper, the menu-bar icon, and the ⌥Space key
//! first, and then the brain (the TypeScript helper program) finishes waking
//! up in the background, so a slow brain never freezes the menu bar; presses
//! that land in those first seconds are noted in the log and dropped. If the
//! brain won't start at all, the app still boots: the pill shows an error
//! face with the exact reason, and the log says how to fix it. Once the
//! brain is up, little background loops run forever: one watches the
//! situation board and shows/hides/resizes the pill to match, and one pops
//! the top-right toast for eight seconds when a background task reports in
//! (loudness for the pill's waveform arrives straight from the brain). The
//! trickiest piece is the ⌥Space ceremony: a stopwatch started on key-down
//! decides whether a press was a quick tap (talk, then tap again to send) or
//! a long hold (lock into a hands-free conversation).

// Hide the console window on Windows release builds; harmless elsewhere.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod context;
// Extra summon sources beyond the ⌥Space accelerator: the macOS fn/🌐 key.
mod hotkey;
mod ipc;
mod overlay;
// Host↔TS-core sidecar seam: NDJSON protocol + the bridge process manager.
mod sidecar;
mod state;

use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Listener, LogicalPosition, Manager, WindowEvent};
use tauri_plugin_global_shortcut::{Shortcut, ShortcutState};
use tokio::sync::watch;

use context::FocusedApp;
use ipc::ErrorEvent;
use sidecar::bridge::SidecarBridge;
use state::{AppState, Mode, SessionState};

// --- tuning constants ----------------------------------------------------------

/// The mode-deciding hold threshold (report §1): released before this = Mode 1
/// tap-toggle, still held when it elapses = Mode 2 hands-free lock.
const HOLD_THRESHOLD: Duration = Duration::from_millis(400);

/// Default summon accelerator when `VOX_HOTKEY` is unset. Configurable so a
/// user whose ⌥Space is swallowed (the original bug report) can rebind without
/// a rebuild; the fn/🌐 key (hotkey/fn_key.rs) is the second, always-on route.
const DEFAULT_ACCELERATOR: &str = "Alt+Space";

/// How long a background-task toast stays on screen before auto-hiding.
const TOAST_SECS: u64 = 8;

/// "Snooze for the rest of today", approximated as 12 h — std has no local
/// calendar, and a timezone crate isn't worth adding for a menu item yet.
const SNOOZE_TODAY_MINS: u64 = 12 * 60;

// --- the brain slot ---------------------------------------------------------------

/// Late-binding holder for the sidecar bridge (the one brain). setup()
/// manages it EMPTY before any window/tray exists; the async boot task fills
/// it exactly once when the sidecar handshake completes. Why: booting the
/// sidecar takes seconds (worst case the 15 s handshake timeout), and
/// blocking setup on it would freeze the app UI-less — no tray, no ⌥Space,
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
pub struct BridgeSlot(OnceLock<Arc<SidecarBridge>>);

impl BridgeSlot {
    /// The empty slot; setup() manages it as tauri State.
    fn new() -> Self {
        BridgeSlot(OnceLock::new())
    }

    /// Fill the slot (the boot task, exactly once; later fills are ignored —
    /// there is only one boot task, so this can't actually happen).
    fn fill(&self, bridge: Arc<SidecarBridge>) {
        let _ = self.0.set(bridge);
    }

    /// The bridge, or `None` while boot is still running (or after it
    /// failed). `what` names the dropped intent in the log so a boot-window
    /// gesture is diagnosable.
    fn get(&self, what: &str) -> Option<Arc<SidecarBridge>> {
        let bridge = self.0.get().cloned();
        if bridge.is_none() {
            eprintln!("[bridge] {what} ignored: sidecar still booting (or failed to start)");
        }
        bridge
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

// --- entry point ----------------------------------------------------------------

fn main() {
    tauri::Builder::default()
        // Autostart via launch agent; actual enable/disable is a hub setting later.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        // The global-shortcut plugin registers inside setup() instead, so its
        // handler can capture the bridge slot built there.
        .invoke_handler(tauri::generate_handler![
            wake,
            send,
            cancel,
            lock_handsfree,
            end_session,
            background_current,
            approve,
            snooze,
            open_hub,
            expand_session,
            collapse_to_pill,
            send_text,
            resize_for,
            get_state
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
    // Accessory = no Dock icon, no app menu: the product lives in the tray and
    // the pill — "feels like a raycast, not an app" (report §5).
    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Accessory);

    // 1. The bridge SLOT — managed empty, filled by the boot task in step 6.
    //    Every intent surface (tray, hotkey, the 13 webview commands, window
    //    events) reaches the brain through it and drops intents (with a log)
    //    while boot is still running. Blocking setup on the boot itself would
    //    freeze the app UI-less — no tray, no ⌥Space — for up to the 15 s
    //    sidecar handshake timeout on a slow launch.
    let slot = Arc::new(BridgeSlot::new());
    app.manage(slot.clone());

    // 1b. The initial-state notebook: a webview that mounts after a broadcast
    //     pulls the current picture from here (get_state). Managed before the
    //     boot task so a fast boot FAILURE has somewhere to record its error.
    let status = Arc::new(AppStatus::default());
    app.manage(status.clone());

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

    // 5. Summon keys. One shared HoldTracker carries the tap-vs-hold decision
    //    from press to release, and BOTH sources (the accelerator and the fn
    //    key) write to it — so the generation-stamped stopwatch stays race-free
    //    no matter which source armed it. The fn/🌐 key exists because the
    //    accelerator is swallowed on some machines (the original bug report).
    let tracker: Arc<Mutex<HoldTracker>> = Arc::default();
    register_hotkey(app, slot.clone(), tracker.clone(), focus_rx.clone())?;
    spawn_fn_key_source(slot.clone(), tracker, focus_rx);

    // 6. The brain: the TS core sidecar, the ONLY brain this app has. Booted
    //    on a background task so a slow/wedged sidecar handshake never blocks
    //    the tray/hotkey above. No audio engine is built host-side: the TS
    //    core's voxd owns the microphone, and the bridge's reader thread
    //    emits `audio:level` itself from the sidecar's `level` lines. The
    //    state pump attaches here too — before the brain exists there is no
    //    state to mirror. If spawn/handshake fails the app STILL boots:
    //    `boot_failed` puts the pill on its error face with the exact reason
    //    (the slot stays empty, so later intents are dropped with a log).
    let handle = app.handle().clone();
    let boot_slot = slot.clone();
    tauri::async_runtime::spawn(async move {
        match SidecarBridge::spawn(handle.clone()).await {
            Ok(bridge) => {
                // Read every ready field here: this is also the one boot log
                // line support can ask for ("what did the brain say?").
                let info = bridge.ready_info();
                eprintln!(
                    "[boot] TS core ready: session={} brain={} model={} \
                     voice_ok={} engine_ok={}",
                    info.session_id, info.brain, info.model, info.voice_ok, info.engine_ok
                );
                let bridge = Arc::new(bridge);
                boot_slot.fill(bridge.clone());
                spawn_state_pump(handle, &bridge);
            }
            Err(e) => boot_failed(&handle, &e),
        }
    });
    listen_for_toasts(app);

    // 7. Latch the hub's one-time ready ack (see show_hub_then_collapse_pill):
    //    the hub page emits `hub:ready` exactly once per webview lifetime, and
    //    the window is created hidden at boot, so on some platforms the ack
    //    can land before the first expand ever registers a listener.
    app.listen_any(ipc::EV_HUB_READY, |_| {
        HUB_ACKED.store(true, Ordering::SeqCst);
    });

    // 8. First run: surface the Flow A wizard (permission ladder + tutorial).
    show_onboarding_on_first_run(app.handle());

    Ok(())
}

/// Sidecar spawn/handshake failed — the app must STILL boot, just brainless.
/// Three things, in order: log the exact cause with fix guidance (stderr is
/// the support channel), tell every webview via an `error` event carrying the
/// underlying message verbatim, and put the board on `SessionState::Error` so
/// the pill shows its error face (S8) instead of sitting silently idle. The
/// slot stays empty forever after this — no panic, no fake Idle.
fn boot_failed(app: &AppHandle, cause: &str) {
    eprintln!("[boot] sidecar failed to start: {cause}");
    eprintln!(
        "[boot] fix guidance: is node installed? does <voxroot>/node_modules/.bin/tsx exist? \
         (run `npm install` at the vox repo root; set VOX_TS_ROOT if the app can't find it)"
    );
    let message = format!("sidecar failed to start: {cause}");
    let error = ErrorEvent {
        kind: "sidecar_boot".to_string(),
        message,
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

/// Show the onboarding window once per install. v1 marker = an empty file in
/// the app data dir, written immediately so a crash mid-wizard can't loop the
/// wizard forever; the tray's "Welcome tour…" item re-opens it on demand.
/// TODO(onboarding-complete): replace the marker with a real settings store
/// that the wizard's "Finish setup" button writes through.
fn show_onboarding_on_first_run(app: &AppHandle) {
    let Some(win) = app.get_webview_window("onboarding") else {
        return; // window missing from tauri.conf.json; nothing to show
    };
    let Ok(dir) = app.path().app_data_dir() else {
        return; // no data dir (sandbox oddity): skip rather than nag every boot
    };
    let marker = dir.join("onboarded");
    if marker.exists() {
        return;
    }
    if let Err(e) = std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&marker, b"")) {
        // Can't persist the marker; still show the wizard this launch.
        eprintln!(
            "[main] first-run marker failed at {}: {e}",
            marker.display()
        );
    }
    let _ = win.show();
    let _ = win.set_focus();
}

// --- tray (report §5.2) ----------------------------------------------------------

/// Status-bar item: the app's only permanent visible presence. Every entry is
/// a thin jump into the [`SidecarBridge`] (resolved through the [`BridgeSlot`]
/// so the tray can exist before the brain finished booting) or a window op —
/// no logic lives in menus.
fn build_tray(app: &tauri::App, slot: Arc<BridgeSlot>) -> tauri::Result<()> {
    let wake_item = MenuItemBuilder::with_id("wake", "Wake")
        .accelerator("Alt+Space") // display hint; the real binding is the global shortcut
        .build(app)?;
    let handsfree_item =
        MenuItemBuilder::with_id("handsfree", "Start hands-free (hold ⌥Space)").build(app)?;
    let snooze_menu = SubmenuBuilder::new(app, "Snooze")
        .text("snooze_15", "For 15 minutes")
        .text("snooze_60", "For 1 hour")
        .text("snooze_today", "For the rest of today")
        .build()?;
    let open_hub_item = MenuItemBuilder::with_id("open_hub", "Open Hub…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    // Re-entry to the first-run wizard (it auto-shows once per install; this
    // is the only way back to the permission ladder / hotkey tutorial after).
    let onboarding_item = MenuItemBuilder::with_id("onboarding", "Welcome tour…").build(app)?;
    // Permission health deliberately has NO tray entry: the only honest
    // snapshot lives on the perms:changed stream (context/focused_app.rs),
    // rendered in the hub PermsPage and the onboarding permission ladder.
    // A tray submenu would need that same live feed wired in; hardcoded
    // rows here previously claimed ✓ regardless of the real TCC state.
    let menu = MenuBuilder::new(app)
        .item(&wake_item)
        .item(&handsfree_item)
        .separator()
        .item(&snooze_menu)
        .item(&open_hub_item)
        .item(&onboarding_item)
        .separator()
        .item(&PredefinedMenuItem::quit(app, Some("Quit Vox"))?)
        .build()?;

    let mut tray = TrayIconBuilder::with_id("vox-tray")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .tooltip("Vox — voice agent")
        .on_menu_event(move |app, event| {
            // Session items resolve the brain per-click: an empty slot (still
            // booting) drops the click with a log instead of blocking. Window
            // items (open_hub, onboarding) never need the brain at all.
            let s = |what: &str| slot.get(what);
            match event.id().as_ref() {
                // A menu click can't be "held", so tray Wake skips the hold
                // ceremony and goes straight to Mode-1 capture (the sidecar's
                // talk-key tap opens the mic).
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
                "open_hub" => show_hub_then_collapse_pill(app),
                "onboarding" => {
                    if let Some(win) = app.get_webview_window("onboarding") {
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                }
                // "quit" is handled by the predefined item. Anything else is
                // a menu id we forgot to wire.
                other => eprintln!("[tray] unhandled menu id '{other}'"),
            }
        });
    // No bundled icon in the week-1 spike (bundle.active = false), so fall
    // back to a text status item — invisible tray = undiscoverable app.
    tray = match app.default_window_icon() {
        Some(icon) => tray.icon(icon.clone()),
        None => tray.title("Vox"),
    };
    tray.build(app)?;
    Ok(())
}

// --- ⌥Space hold ceremony (report S4 — the most important micro-interaction) -----

/// What the *release* of a summon key should do, decided at press time from
/// the FSM snapshot. One shared tracker (behind a mutex, never held across an
/// await) carries the decision from the press event to the release event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum ReleaseAction {
    /// Nothing pending — press happened in a state the hotkey ignores.
    #[default]
    Nothing,
    /// Press started the wake ceremony: whoever resolves FIRST wins — the
    /// stopwatch (still held at 400 ms → hands-free lock) or the release
    /// (came up first → Mode-1 tap). `resolved` records which side won.
    WakeOrLock,
    /// Press landed during PTT capture: this is the "second tap" → send.
    Send,
    /// Press landed while hands-free locked: tap = dismiss the session.
    Dismiss,
}

/// Press/release bookkeeping shared by every summon source (the accelerator
/// and the fn key). `generation` invalidates stale 400 ms stopwatches: EVERY
/// press — including the inert busy-state press — bumps it, so a timer armed
/// by an earlier press can never fire after a newer press superseded it.
#[derive(Default)]
struct HoldTracker {
    /// Bumped on every press; the stopwatch only fires if this still matches.
    generation: u64,
    /// True between a press and its release.
    down: bool,
    /// The pending release action decided at press time.
    on_release: ReleaseAction,
    /// WakeOrLock only: set true by whichever of {stopwatch, release} acts
    /// first, so the other becomes a no-op. This is the handshake that makes
    /// a boundary press (release at ~400 ms) resolve to EXACTLY ONE action —
    /// never both-nothing (a swallowed press) and never both (a double fire).
    resolved: bool,
}

/// Register the summon accelerator (`VOX_HOTKEY`, default ⌥Space) and translate
/// its raw key events into session commands via the shared [`HoldTracker`].
///
/// The disambiguation ceremony (report S4, §1): key-down arms a 400 ms
/// stopwatch; if the key is still down when it elapses, the stopwatch locks
/// hands-free; if the key comes up first, the release resolves to a Mode-1 tap.
/// A `resolved` flag lets whichever fires first win, so the fuzzy 400 ms
/// boundary always lands on exactly one action. The sidecar's board has no
/// "undecided" state, so nothing is sent at key-down — the pill appears when
/// the resolved gesture starts capture. A second tap while capturing is
/// "send"; a tap while locked hands-free dismisses the session.
fn register_hotkey(
    app: &tauri::App,
    slot: Arc<BridgeSlot>,
    tracker: Arc<Mutex<HoldTracker>>,
    focus_rx: watch::Receiver<Option<FocusedApp>>,
) -> Result<(), Box<dyn std::error::Error>> {
    // Configurable so a user whose ⌥Space is swallowed can rebind without a
    // rebuild; a bad string logs and falls back to the default rather than
    // leaving the app with no accelerator at all.
    let accel_str = std::env::var("VOX_HOTKEY").unwrap_or_else(|_| DEFAULT_ACCELERATOR.to_string());
    let accelerator = Shortcut::from_str(&accel_str).unwrap_or_else(|e| {
        eprintln!(
            "[hotkey] VOX_HOTKEY '{accel_str}' is invalid ({e}); using {DEFAULT_ACCELERATOR}"
        );
        Shortcut::from_str(DEFAULT_ACCELERATOR).expect("default accelerator parses")
    });
    eprintln!("[hotkey] summon accelerator registered: {accel_str}");
    let want = accelerator;
    app.handle().plugin(
        tauri_plugin_global_shortcut::Builder::new()
            .with_shortcuts([accelerator])?
            .with_handler(move |_app, shortcut, event| {
                if *shortcut != want {
                    return;
                }
                // A log line on EVERY press: the original bug was "⌥Space does
                // nothing" with no way to tell if the press even arrived.
                let pressed = matches!(event.state(), ShortcutState::Pressed);
                eprintln!(
                    "[hotkey] accelerator {}",
                    if pressed { "pressed" } else { "released" }
                );
                // Brain still booting (empty slot): the press is dropped with
                // a log — the tray is already up, so the app is visibly alive.
                let Some(session) = slot.get("accelerator") else {
                    return;
                };
                match event.state() {
                    ShortcutState::Pressed => on_hotkey_pressed(&session, &tracker, &focus_rx),
                    ShortcutState::Released => on_hotkey_released(&session, &tracker),
                }
            })
            .build(),
    )?;
    Ok(())
}

/// Wire the fn/🌐 key into the SAME ceremony as the accelerator. Its press and
/// release run [`on_hotkey_pressed`]/[`on_hotkey_released`] against the shared
/// tracker, so tap-vs-hold and generation stamping behave identically no matter
/// which key the user reached for.
fn spawn_fn_key_source(
    slot: Arc<BridgeSlot>,
    tracker: Arc<Mutex<HoldTracker>>,
    focus_rx: watch::Receiver<Option<FocusedApp>>,
) {
    let press = {
        let slot = slot.clone();
        let tracker = tracker.clone();
        let focus_rx = focus_rx.clone();
        move || {
            eprintln!("[hotkey] fn pressed");
            if let Some(session) = slot.get("fn") {
                on_hotkey_pressed(&session, &tracker, &focus_rx);
            }
        }
    };
    let release = move || {
        eprintln!("[hotkey] fn released");
        if let Some(session) = slot.get("fn") {
            on_hotkey_released(&session, &tracker);
        }
    };
    hotkey::spawn_fn_key_listener(press, release);
}

/// Key-down half of the ceremony: decide (from the FSM snapshot) what this
/// press means and arm the 400 ms stopwatch that turns a held key into a
/// hands-free lock.
fn on_hotkey_pressed(
    session: &Arc<SidecarBridge>,
    tracker: &Arc<Mutex<HoldTracker>>,
    focus_rx: &watch::Receiver<Option<FocusedApp>>,
) {
    let current = session.state_rx().borrow().state;
    match current {
        // Idle — or Background: the detached turn keeps running on its own
        // task (Flow D) and a summon starts a NEW session, so backgrounding
        // work must never make the app unsummonable for the task's duration.
        SessionState::Idle | SessionState::Background => {
            // Never wake over a password manager / secure field (report §2.3).
            if context::is_sensitive_context(&focus_rx.borrow()) {
                eprintln!("[hotkey] wake suppressed: sensitive app in focus");
                return;
            }
            let generation = {
                let mut t = tracker.lock().unwrap();
                t.generation += 1;
                t.down = true;
                t.on_release = ReleaseAction::WakeOrLock;
                t.resolved = false; // fresh ceremony; neither side has acted yet
                t.generation
            };
            // Nothing is sent at key-down: the sidecar has no "undecided"
            // state (its board is snapshot truth), so the gesture resolves
            // first — the quick-tap release or the stopwatch below — and the
            // pill appears when capture actually starts.
            // The stopwatch: if the key is still down (same press generation)
            // and no release resolved the ceremony first, this press is a
            // HOLD → hands-free lock. Claiming `resolved` here is what stops a
            // near-simultaneous release from ALSO acting (double fire).
            let s = session.clone();
            let t = tracker.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(HOLD_THRESHOLD).await;
                let lock = {
                    let mut g = t.lock().unwrap();
                    let win = g.down && g.generation == generation && !g.resolved;
                    if win {
                        g.resolved = true; // we own the decision now
                    }
                    win
                };
                if lock {
                    s.lock_handsfree().await;
                }
            });
        }
        // Already capturing → this press is the Mode-1 "second tap". The
        // action fires on release so a nervous long-press can't double-send.
        SessionState::PttCapture => {
            let mut t = tracker.lock().unwrap();
            t.generation += 1;
            t.down = true;
            t.on_release = ReleaseAction::Send;
        }
        // Locked hands-free ("until dismissed", report §1): a tap dismisses.
        SessionState::HandsfreeLocked => {
            let mut t = tracker.lock().unwrap();
            t.generation += 1;
            t.down = true;
            t.on_release = ReleaseAction::Dismiss;
        }
        // Busy states (thinking/acting/speaking/…): the hotkey stays inert —
        // interruption belongs to barge-in and the pill's own controls, and an
        // accidental press must never cancel a running task. Still bump the
        // generation: a press that sets `down` without invalidating an earlier
        // press's stopwatch would let that stale timer fire lock_handsfree from
        // this inert press (whose contract is "do nothing").
        _ => {
            let mut t = tracker.lock().unwrap();
            t.generation += 1;
            t.down = true;
            t.on_release = ReleaseAction::Nothing;
        }
    }
}

/// Key-up half of the ceremony: perform whatever the press decided.
fn on_hotkey_released(session: &Arc<SidecarBridge>, tracker: &Arc<Mutex<HoldTracker>>) {
    let action = {
        let mut t = tracker.lock().unwrap();
        if !t.down {
            return; // stray release (press predates the app; ignore)
        }
        t.down = false;
        // WakeOrLock: the release resolves to a TAP only if the stopwatch has
        // not already locked hands-free. Whichever side gets here first sets
        // `resolved`, so the fuzzy 400 ms boundary always yields exactly one
        // action — the release is never silently swallowed.
        if t.on_release == ReleaseAction::WakeOrLock {
            if t.resolved {
                return; // the stopwatch already locked; nothing to do
            }
            t.resolved = true; // we win: this is a tap
        }
        t.on_release
    };
    let s = session.clone();
    match action {
        ReleaseAction::WakeOrLock => {
            // Won the race → Mode 1: the talk-key tap opens the mic and streams
            // STT until the next tap. (A hold would have set `resolved` in the
            // stopwatch and returned above.)
            tauri::async_runtime::spawn(async move { s.wake_tap().await });
        }
        ReleaseAction::Send => {
            // The sidecar owns the tap-toggle: "send" is simply the next tap.
            tauri::async_runtime::spawn(async move { s.wake_tap().await });
        }
        ReleaseAction::Dismiss => {
            tauri::async_runtime::spawn(async move { s.end_session().await });
        }
        ReleaseAction::Nothing => {}
    }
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
            // (or a hub opened mid-session) pulls the true board via get_state.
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
// voxd owns the microphone and the host never opens a capture stream.

/// Show the toast window for [`TOAST_SECS`] whenever a background task
/// reports in (`task:updated`). The toast webview renders the payload itself
/// (it receives the same broadcast); this only manages the window. A newer
/// toast restarts the clock: only the latest timer is allowed to hide.
fn listen_for_toasts(app: &tauri::App) {
    let generation = Arc::new(AtomicU64::new(0));
    let handle = app.handle().clone();
    app.listen_any(ipc::EV_TASK_UPDATED, move |_event| {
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

// --- window management helpers ------------------------------------------------------

/// One FSM snapshot → one overlay pose. Idle/Background hide the pill (S0 /
/// Flow D); every other state shows it sized for that face. Resize happens
/// BEFORE show so the pill never flashes at the previous state's size.
fn apply_overlay_for_state(app: &AppHandle, snap: &AppState) {
    let Some(win) = app.get_webview_window("overlay") else {
        return; // window torn down at shutdown; nothing to pose
    };
    match snap.state {
        SessionState::Idle | SessionState::Background => {
            let _ = win.hide();
        }
        other => {
            // While the hub owns the session (Flow F), mid-session transitions
            // must not resurrect the pill; collapse_to_pill hides the hub first
            // and then re-broadcasts, which is what brings the pill back.
            let hub_open = app
                .get_webview_window("hub")
                .and_then(|h| h.is_visible().ok())
                .unwrap_or(false);
            if hub_open {
                return;
            }
            overlay::resize_overlay(&win, &state_name(other));
            if !win.is_visible().unwrap_or(false) {
                let _ = win.show();
            }
        }
    }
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

/// True once the hub webview has emitted `hub:ready`. Latched by a permanent
/// listener in setup (never reset): the ack fires exactly once per page
/// lifetime, and the hub window is created hidden at boot and only ever
/// hidden — never destroyed — so the page can never emit it again.
static HUB_ACKED: AtomicBool = AtomicBool::new(false);

/// Hide the pill (the "collapse" half of the Flow F handoff). Idempotent.
fn hide_pill(app: &AppHandle) {
    if let Some(pill) = app.get_webview_window("overlay") {
        let _ = pill.hide();
    }
}

/// Flow F (expand to hub), in the only safe order: show the hub FIRST, and
/// collapse the pill only after the hub webview acks with `hub:ready`. The
/// zero-gap rule: audio and session keep running through the handoff, and at
/// no frame is *neither* face visible — collapsing before the ack would flash
/// an empty desktop (or drop visual continuity mid-sentence).
fn show_hub_then_collapse_pill(app: &AppHandle) {
    let Some(hub) = app.get_webview_window("hub") else {
        eprintln!("[main] hub window missing; cannot expand");
        return;
    };
    let _ = hub.show();
    let _ = hub.set_focus();
    // `hub:ready` fires exactly once per page lifetime, and closing the hub
    // only hides it (the page stays mounted). So after the FIRST ack every
    // open collapses immediately — waiting again would strand the pill on top
    // of the hub forever and leak a once-listener per open. HUB_ACKED is that
    // memory; `hub.is_visible()` is NOT a valid stand-in, because a hidden
    // hub has usually already acked.
    if HUB_ACKED.load(Ordering::SeqCst) {
        hide_pill(app);
        return;
    }
    // Not acked yet: wait for the first mount. Register BEFORE re-checking the
    // latch so an ack landing between the two can't slip past both paths (a
    // double collapse is just a second, harmless hide()).
    let app2 = app.clone();
    let listener = app.once_any(ipc::EV_HUB_READY, move |_| hide_pill(&app2));
    if HUB_ACKED.load(Ordering::SeqCst) {
        app.unlisten(listener);
        hide_pill(app);
    }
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
            // Hub ✕ is the user's "give me the pill back" (reverse Flow F):
            // re-announce the unchanged snapshot so the state pump re-shows
            // the pill mid-session — plain hide() alone would strand the user
            // faceless until the next FSM transition. The hub is already
            // hidden above, so collapse_to_pill's own hide is a no-op.
            if window.label() == "hub" {
                if let Some(session) = window
                    .app_handle()
                    .try_state::<Arc<BridgeSlot>>()
                    .and_then(|slot| slot.get("hub-close collapse"))
                {
                    tauri::async_runtime::spawn(async move { session.collapse_to_pill().await });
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
// if an arg name converts to camelCase. Async commands that borrow State must
// return Result (tauri limitation), so they all return Result<(), String>
// even though they cannot currently fail.

/// Summon: `mode` absent = key-down (undecided), "push_to_talk" | "hands_free"
/// once resolved. Mirrors the hotkey path for UI-originated wakes.
/// Routing: undecided = no-op (the sidecar's board has no undecided state —
/// the pill appears when capture starts); tap → the sidecar's talk-key;
/// hands_free → the hands-free lock.
#[tauri::command(rename_all = "snake_case")]
async fn wake(slot: tauri::State<'_, Arc<BridgeSlot>>, mode: Option<Mode>) -> Result<(), String> {
    let Some(session) = slot.get("wake") else {
        return Ok(());
    };
    match mode {
        None => {} // undecided key-down; the resolved gesture follows
        Some(Mode::PushToTalk) => session.wake_tap().await,
        Some(Mode::HandsFree) => session.lock_handsfree().await,
    }
    Ok(())
}

/// Mode-1 "second tap" from the UI: stop capturing and run the turn.
/// Routing: another talk-key tap — the sidecar owns the toggle.
#[tauri::command(rename_all = "snake_case")]
async fn send(slot: tauri::State<'_, Arc<BridgeSlot>>) -> Result<(), String> {
    let Some(session) = slot.get("send") else {
        return Ok(());
    };
    session.wake_tap().await;
    Ok(())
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
) -> Result<(), String> {
    let Some(session) = slot.get("cancel") else {
        // No brain (boot failed): the ✕ on the error pill must not no-op.
        hide_pill(&app);
        *status.snapshot.lock().unwrap() = Some(AppState::idle());
        *status.error.lock().unwrap() = None;
        return Ok(());
    };
    session.cancel().await;
    Ok(())
}

/// Enter Mode 2 directly (UI button equivalent of the 400 ms hold).
/// Routing: the sidecar's `lock_start`, 1:1.
#[tauri::command(rename_all = "snake_case")]
async fn lock_handsfree(slot: tauri::State<'_, Arc<BridgeSlot>>) -> Result<(), String> {
    let Some(session) = slot.get("lock_handsfree") else {
        return Ok(());
    };
    session.lock_handsfree().await;
    Ok(())
}

/// Tear the whole session down and park at warm idle.
/// Routing: `interrupt` + `lock_stop` (see `SidecarBridge::end_session`).
#[tauri::command(rename_all = "snake_case")]
async fn end_session(slot: tauri::State<'_, Arc<BridgeSlot>>) -> Result<(), String> {
    let Some(session) = slot.get("end_session") else {
        return Ok(());
    };
    session.end_session().await;
    Ok(())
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
) -> Result<(), String> {
    let Some(session) = slot.get("approve") else {
        return Ok(());
    };
    let _ = id; // single-gate protocol; see doc comment
    session.approve(allow).await;
    Ok(())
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

/// Open the hub window (Flow F handoff — see [`show_hub_then_collapse_pill`])
/// and steer it to `page` — one of the hub's route keys ("live", "skills",
/// "voice", "perms", "settings", "profile", "session:<id>"). The route rides
/// a `hub:navigate` event because the hub webview is created once at boot and
/// only ever hidden, so there is no URL to carry it.
/// Routing: window-only — show hub + navigate event; no FSM side effect, so
/// the bridge is never touched.
#[tauri::command(rename_all = "snake_case")]
fn open_hub(app: AppHandle, page: Option<String>) {
    show_hub_then_collapse_pill(&app);
    if let Some(page) = page {
        ipc::emit_all(&app, ipc::EV_HUB_NAVIGATE, ipc::HubNavigate { page });
    }
}

/// Point the app at one stored session and open the hub on it (Flow F).
/// Routing: window-only today — one sidecar process = one live VoxSession
/// whose id is already stamped on the board, so there is no session store to
/// point at; showing the hub is the whole job and the id is logged + dropped.
#[tauri::command(rename_all = "snake_case")]
async fn expand_session(app: AppHandle, session_id: String) -> Result<(), String> {
    // Hub first, collapse on ack — same zero-gap rule as open_hub.
    show_hub_then_collapse_pill(&app);
    eprintln!("[main] expand_session('{session_id}') ignored: the sidecar has no session store");
    Ok(())
}

/// Reverse of Flow F: hide the hub; the re-broadcast state snapshot makes the
/// state pump re-show the pill if a session is still live.
/// Routing: window logic (hide hub) here; the FSM nudge (re-announce the
/// unchanged snapshot) goes through the bridge.
#[tauri::command(rename_all = "snake_case")]
async fn collapse_to_pill(
    app: AppHandle,
    slot: tauri::State<'_, Arc<BridgeSlot>>,
) -> Result<(), String> {
    if let Some(hub) = app.get_webview_window("hub") {
        let _ = hub.hide();
    }
    let Some(session) = slot.get("collapse_to_pill") else {
        return Ok(());
    };
    session.collapse_to_pill().await;
    Ok(())
}

/// Typed input from the hub composer (replies stay text-only — no surprise audio).
/// Routing: the sidecar runs everything in its single live VoxSession, so the
/// `session_id` is dropped by design (documented on `SidecarBridge::send_text`).
#[tauri::command(rename_all = "snake_case")]
async fn send_text(
    slot: tauri::State<'_, Arc<BridgeSlot>>,
    session_id: String,
    text: String,
) -> Result<(), String> {
    let Some(session) = slot.get("send_text") else {
        return Ok(());
    };
    let _ = session_id; // single-session sidecar; see doc comment
    session.send_text(text).await;
    Ok(())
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
        .0
        .get()
        .map(|bridge| bridge.state_rx().borrow().clone())
        .or_else(|| status.snapshot.lock().unwrap().clone());
    InitialState {
        state,
        error: status.error.lock().unwrap().clone(),
    }
}
