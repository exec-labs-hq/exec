//! On-demand frontmost-app snapshot for the voice-key wake guard.
//!
//! Reads the active macOS application via `NSWorkspace` and its frontmost
//! visible window title via CoreGraphics (`screen::windows::visible`), with
//! zero background polling loops, zero subprocess spawns, and zero TCC prompts.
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

/// Read the currently focused app on demand without prompting or spawning subprocesses.
#[cfg(target_os = "macos")]
pub fn current_focused_app() -> Option<FocusedApp> {
    use objc2_app_kit::NSWorkspace;

    let front = NSWorkspace::sharedWorkspace().frontmostApplication()?;
    let bundle_id = front
        .bundleIdentifier()
        .map(|id| id.to_string())
        .unwrap_or_default();
    let pid = front.processIdentifier();
    let window_title = crate::screen::windows::visible()
        .into_iter()
        .find(|window| window.pid == pid && !window.title.trim().is_empty())
        .map(|window| window.title)
        .unwrap_or_default();
    from_parts(&bundle_id, &window_title)
}

#[cfg(not(target_os = "macos"))]
pub fn current_focused_app() -> Option<FocusedApp> {
    None
}

pub(crate) fn from_parts(bundle_id: &str, window_title: &str) -> Option<FocusedApp> {
    let bundle_id = bundle_id.trim();
    if bundle_id.is_empty() {
        return None;
    }
    let (is_terminal, is_editor) = classify(bundle_id);
    Some(FocusedApp {
        bundle_id: bundle_id.to_string(),
        window_title: window_title.trim().to_string(),
        is_terminal,
        is_editor,
    })
}
// --- tests ----------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::{classify, from_parts};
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

    #[test]
    fn from_parts_ignores_empty_bundle_and_trims_window_title() {
        assert_eq!(from_parts("   ", "Window"), None);
        let app = from_parts("com.apple.Terminal", "  zsh - exec  ").expect("focused app");
        assert_eq!(app.bundle_id, "com.apple.Terminal");
        assert_eq!(app.window_title, "zsh - exec");
        assert!(app.is_terminal);
        assert!(!app.is_editor);
    }
}
