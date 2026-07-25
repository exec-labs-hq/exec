//! Focused-app watcher — knows which app the user is in, right now.
//!
//! Why: the frontmost app decides two things — whether it is safe to WAKE
//! (never over a password manager, report §2.3), and, in a future phase, how
//! the agent should insert text (type vs paste vs clipboard — the "Claude-Code
//! paste lesson", report §11.4: pasting a wall of text into a terminal REPL is
//! destructive, an editor buffer takes it fine). Only the wake guard consumes
//! the snapshot today; the agent-insertion feed is not wired yet.
//! How it fits: 1 s OS poll → dedup → `watch::Receiver<Option<FocusedApp>>` →
//! main.rs's `sensitive_field_guard` wake suppression (the sole consumer for
//! now; the classification fields below await the agent-context feed).
//!
//! Plain English: a background helper asks macOS every second "what app is in
//! front, and what's its window called?" using the built-in `osascript` tool.
//! It only announces when the answer changes, so listeners aren't spammed. If
//! macOS refuses to answer (permission not granted yet), it announces "don't
//! know" and fires one permission alert — not one per second.

use tokio::sync::watch;

// --- STUB — swap-in: objc2 / windows crates ----------------------------------
// Polling `osascript` once a second is the zero-dependency v1:
//   - macOS real thing: NSWorkspace didActivateApplicationNotification via the
//     `objc2` + `objc2-app-kit` crates — event-driven (0 ms latency, no
//     subprocess per second) plus AX API for the focused *window* title.
//   - Windows: Win32 GetForegroundWindow + GetWindowThreadProcessId via the
//     `windows` crate. Until then the non-macOS build publishes `None`.
// What changes on swap-in: `query_frontmost()` is replaced by an OS callback
// pushing into the same watch channel; the public API below does not move.
// ------------------------------------------------------------------------------

/// Snapshot of the frontmost app. Published on the watch channel only when it
/// differs from the previous snapshot, so subscribers can react per-change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FocusedApp {
    /// macOS bundle identifier (e.g. `com.apple.Terminal`); the stable key
    /// every classification table matches against.
    pub bundle_id: String,
    /// Front window's title — extra context for the agent ("which file/tab"),
    /// empty when the app has no window or the title is unreadable.
    pub window_title: String,
    /// True for known terminal emulators. Intended (future agent-context feed)
    /// to make the agent *type* short commands there rather than paste
    /// multi-line blobs (report §11.4); not consumed yet.
    pub is_terminal: bool,
    /// True for known code editors, where paste/insert of large text is safe
    /// and "user is coding" context applies. Also awaiting the agent feed.
    pub is_editor: bool,
}

// --- classification tables ----------------------------------------------------
// These tables drive insertion strategy + the agent's system context (report
// §11.4). Growing them is cheap and safe; misclassification just means a
// suboptimal insertion strategy, never data loss.

/// Terminal emulators: Terminal, iTerm2, WezTerm, Ghostty, kitty.
const TERMINAL_BUNDLE_IDS: &[&str] = &[
    "com.apple.Terminal",
    "com.googlecode.iterm2",
    "com.github.wez.wezterm",
    "com.mitchellh.ghostty",
    "net.kovidgoyal.kitty",
];

/// Code editors matched exactly: VS Code, Cursor, Zed, Xcode.
const EDITOR_BUNDLE_IDS: &[&str] = &[
    "com.microsoft.VSCode",
    "com.todesktop.230313mzl4w4u92", // Cursor ships under a ToDesktop id
    "dev.zed.Zed",
    "com.apple.dt.Xcode",
];

/// JetBrains IDEs all share this bundle-id prefix (IntelliJ, PyCharm, …),
/// so one prefix check covers the whole family.
const EDITOR_BUNDLE_PREFIXES: &[&str] = &["com.jetbrains."];

/// Classify a bundle id into (is_terminal, is_editor) from the tables above.
/// Split out from the watcher so the tables are unit-testable without an OS.
pub(crate) fn classify(bundle_id: &str) -> (bool, bool) {
    let is_terminal = TERMINAL_BUNDLE_IDS.contains(&bundle_id);
    let is_editor = EDITOR_BUNDLE_IDS.contains(&bundle_id)
        || EDITOR_BUNDLE_PREFIXES
            .iter()
            .any(|p| bundle_id.starts_with(p));
    (is_terminal, is_editor)
}

// --- watcher -------------------------------------------------------------------

/// Start the 1 s frontmost-app poll and hand back its watch channel.
/// `None` means "unknown" — either the OS refused (permission missing) or the
/// platform isn't supported yet. Call once at boot; the task lives for the
/// app's lifetime and stops itself if every receiver is dropped.
pub fn spawn_focused_app_watcher(app: tauri::AppHandle) -> watch::Receiver<Option<FocusedApp>> {
    let (tx, rx) = watch::channel(None);
    tauri::async_runtime::spawn(watch_loop(app, tx));
    rx
}

/// The poll loop. Runs the blocking `osascript` call off the async threads,
/// dedups against the last published value, and latches permission errors so
/// `perms:changed` fires on state *transitions* only — never once per second.
async fn watch_loop(app: tauri::AppHandle, tx: watch::Sender<Option<FocusedApp>>) {
    // Plain words: `Option<bool>` is a three-way flag — None = "haven't asked
    // the OS yet", Some(true/false) = last known answer. We alert the UI only
    // when the answer flips, which is what "latch" means here. All three grants
    // are latched so each onboarding row goes green the moment the user grants
    // it (accessibility via osascript, screen + mic via native preflights).
    let mut accessibility_ok: Option<bool> = None;
    let mut screen_ok: Option<bool> = None;
    let mut mic_ok: Option<bool> = None;

    let mut ticker = tokio::time::interval(std::time::Duration::from_secs(1));
    // After laptop sleep, don't fire a burst of catch-up polls — one is enough.
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        ticker.tick().await;
        if tx.is_closed() {
            return; // no listeners left (app tearing down) — stop polling
        }

        // osascript takes ~50–100 ms; run it on a blocking thread so the other
        // tasks sharing this runtime (the state pump, toast timers, the hold
        // stopwatch) never stall behind it. Audio lives in the TS-core sidecar,
        // not here — no host-side capture task shares this runtime.
        let result = tauri::async_runtime::spawn_blocking(query_frontmost)
            .await
            .unwrap_or_else(|e| Err(format!("focused-app poll task died: {e}")));

        let (snapshot, ok_now) = match result {
            Ok(found) => (found, true),
            Err(err) => {
                // Typical failure: Automation/Accessibility not granted —
                // osascript prints e.g. "osascript is not allowed assistive
                // access. (-25211)". Log once per transition, not per poll.
                if accessibility_ok != Some(false) {
                    eprintln!("[context] frontmost query failed: {err}");
                }
                (None, false)
            }
        };

        // Latched permission signal: emit only when a grant flips. This module
        // observes all three — accessibility (osascript success above), screen
        // (cheap preflight), and mic (AVFoundation authorization status). A grant
        // still `None` means "not asked yet" (mic before its first prompt) —
        // renderers paint that as pending ("…"), never as denied.
        let screen_now = crate::permissions::preflight_screen();
        let mic_now = crate::permissions::preflight_mic();
        if accessibility_ok != Some(ok_now) || screen_ok != screen_now || mic_ok != mic_now {
            accessibility_ok = Some(ok_now);
            screen_ok = screen_now;
            mic_ok = mic_now;
            crate::ipc::emit_all(
                &app,
                crate::ipc::EV_PERMS_CHANGED,
                crate::ipc::PermsChanged {
                    mic: mic_now,
                    accessibility: ok_now,
                    screen: screen_now,
                },
            );
        }

        // Dedup: watch subscribers only wake on real focus changes.
        if *tx.borrow() != snapshot {
            let _ = tx.send(snapshot);
        }
    }
}

// --- platform queries ------------------------------------------------------------

/// Ask macOS which app is frontmost (blocking, ~50–100 ms — call off-runtime).
/// `Ok(Some(_))` = answer; `Err` = the OS refused (treated as a permission
/// problem upstream). The AppleScript `try` block keeps a missing front
/// window (menubar-only apps) from failing the whole query.
#[cfg(target_os = "macos")]
fn query_frontmost() -> Result<Option<FocusedApp>, String> {
    const SCRIPT: &str = r#"tell application "System Events"
    set p to first process whose frontmost is true
    set bid to bundle identifier of p
    set t to ""
    try
        set t to name of front window of p
    end try
    return bid & linefeed & t
end tell"#;

    use std::io::Read;
    use std::os::unix::process::CommandExt;
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    let mut command = std::process::Command::new("osascript");
    command
        .arg("-e")
        .arg(SCRIPT)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    let mut child = command
        .spawn()
        .map_err(|_| "failed to start the focused-app query".to_string())?;
    let deadline = Instant::now() + Duration::from_secs(2);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                let id = child.id();
                unsafe { libc::kill(-(id as i32), libc::SIGKILL) };
                let _ = child.wait();
                return Err("focused-app query timed out".into());
            }
            Err(_) => return Err("focused-app query could not be monitored".into()),
        }
    };
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    if let Some(mut pipe) = child.stdout.take() {
        let _ = pipe.read_to_end(&mut stdout);
    }
    if let Some(mut pipe) = child.stderr.take() {
        let _ = pipe.read_to_end(&mut stderr);
    }
    if !status.success() {
        return Err(String::from_utf8_lossy(&stderr).trim().to_string());
    }

    let text = String::from_utf8_lossy(&stdout);
    let mut lines = text.lines();
    let bundle_id = lines.next().unwrap_or("").trim().to_string();
    let window_title = lines.next().unwrap_or("").trim().to_string();
    if bundle_id.is_empty() {
        // Success exit but no id (rare: process without a bundle) — treat as
        // unknown, not as a permission failure.
        return Ok(None);
    }

    let (is_terminal, is_editor) = classify(&bundle_id);
    Ok(Some(FocusedApp {
        bundle_id,
        window_title,
        is_terminal,
        is_editor,
    }))
}

/// Non-macOS stub: always "unknown", never an error (so no false permission
/// alerts). See the STUB block at the top for the Windows swap-in plan.
#[cfg(not(target_os = "macos"))]
fn query_frontmost() -> Result<Option<FocusedApp>, String> {
    Ok(None)
}

// --- tests ----------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::classify;

    #[test]
    fn terminals_classify_as_terminal_only() {
        for id in super::TERMINAL_BUNDLE_IDS {
            assert_eq!(classify(id), (true, false), "bundle {id}");
        }
    }

    #[test]
    fn editors_classify_as_editor_only() {
        for id in super::EDITOR_BUNDLE_IDS {
            assert_eq!(classify(id), (false, true), "bundle {id}");
        }
        // JetBrains family matches by prefix, any product id.
        assert_eq!(classify("com.jetbrains.intellij"), (false, true));
        assert_eq!(classify("com.jetbrains.pycharm"), (false, true));
    }

    #[test]
    fn everything_else_is_neither() {
        assert_eq!(classify("com.apple.Safari"), (false, false));
        assert_eq!(classify(""), (false, false));
        // Prefix must anchor at the start — no substring false positives.
        assert_eq!(classify("org.example.com.jetbrains.fake"), (false, false));
    }
}
