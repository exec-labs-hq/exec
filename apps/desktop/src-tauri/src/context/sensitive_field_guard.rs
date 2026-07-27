//! Sensitive-context guard — the overlay refuses to wake over secrets.
//!
//! Why: report §2.3 privacy rule — a voice agent that can be summoned while a
//! password manager or banking window is frontmost invites transcribing (and
//! shipping to an LLM) exactly the text that must never leave the machine.
//! Without this guard the wake hotkey works everywhere, including there.
//! How it fits: hotkey handler asks `is_sensitive_context(&focused)` with the
//! latest `focused_app` watcher value → true means the wake gesture is
//! silently ignored.
//!
//! Plain English: one yes/no question — "does the front app look like a place
//! where secrets live?". It checks a short list of known password apps and a
//! few money-related words in the app's name or window title. When in doubt
//! about a *known* app it says yes (blocking a wake is annoying; leaking a
//! password is unforgivable); when the front app is *unknown* it says no, so
//! people who never granted the accessibility permission still get an app.

use super::focused_app::FocusedApp;

// --- STUB — swap-in: objc2 + AX API ------------------------------------------
// Real per-field detection asks the Accessibility API for the *focused UI
// element* and checks its role == kAXSecureTextFieldRole (a password box) via
// the `objc2` / `accessibility` crates. That catches a password field inside
// any app — e.g. a browser login page — not just whole known apps.
// Table-by-app is the honest v1: coarse, but zero deps and zero false safety.
// What changes on swap-in: this function gains an AX query for the focused
// element; the app/keyword tables stay as the fast first-pass check.
// ------------------------------------------------------------------------------

/// Whole apps that are sensitive by nature: password managers + the OS
/// credential store. Frontmost = never wake, no further questions.
const SENSITIVE_BUNDLE_IDS: &[&str] = &[
    "com.1password.1password",    // 1Password 8+
    "com.agilebits.onepassword7", // 1Password 7 (still widely installed)
    "com.bitwarden.desktop",      // Bitwarden
    "org.keepassxc.keepassxc",    // KeePassXC
    "com.apple.keychainaccess",   // Keychain Access
    "com.apple.Passwords",        // macOS Passwords app (Sequoia+)
];

/// Money/credential words matched case-insensitively against the bundle id
/// AND the window title — so "Chase Bank — Log in" in any browser trips it.
/// Deliberately trigger-happy: a false positive costs one ignored wake tap,
/// a false negative costs a leaked secret.
const SENSITIVE_KEYWORDS: &[&str] = &[
    "password", "passkey", "bank", "banking", "paypal", "venmo", "wallet",
];

/// The privacy gate (report §2.3): true = the wake gesture must be ignored.
/// `None` (focused app unknown) returns false on purpose — see the module
/// header for why unknown must not brick the hotkey.
pub fn is_sensitive_context(focused: &Option<FocusedApp>) -> bool {
    let Some(app) = focused else {
        return false;
    };

    if SENSITIVE_BUNDLE_IDS.contains(&app.bundle_id.as_str()) {
        return true;
    }

    // Lowercase once, then substring-scan both fields against the keyword list.
    let haystack = format!(
        "{} {}",
        app.bundle_id.to_lowercase(),
        app.window_title.to_lowercase()
    );
    SENSITIVE_KEYWORDS.iter().any(|kw| haystack.contains(kw))
}

// --- tests ----------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a snapshot without going through the OS watcher.
    fn app(bundle_id: &str, title: &str) -> Option<FocusedApp> {
        Some(FocusedApp {
            bundle_id: bundle_id.to_string(),
            window_title: title.to_string(),
            is_terminal: false,
            is_editor: false,
        })
    }

    #[test]
    fn every_listed_password_manager_is_sensitive() {
        for id in SENSITIVE_BUNDLE_IDS {
            assert!(is_sensitive_context(&app(id, "")), "bundle {id}");
        }
    }

    #[test]
    fn banking_keywords_trip_on_window_title_case_insensitively() {
        assert!(is_sensitive_context(&app(
            "com.apple.Safari",
            "Chase BANK — Log in"
        )));
        assert!(is_sensitive_context(&app(
            "com.apple.Safari",
            "PayPal checkout"
        )));
        assert!(is_sensitive_context(&app(
            "org.mozilla.firefox",
            "Reset your Password"
        )));
    }

    #[test]
    fn keywords_trip_on_bundle_id_too() {
        assert!(is_sensitive_context(&app("com.venmo.desktop", "Home")));
    }

    #[test]
    fn ordinary_apps_are_not_sensitive() {
        assert!(!is_sensitive_context(&app(
            "com.apple.Terminal",
            "zsh — exec"
        )));
        assert!(!is_sensitive_context(&app(
            "com.microsoft.VSCode",
            "main.rs"
        )));
    }

    #[test]
    fn unknown_context_never_blocks_the_wake() {
        assert!(!is_sensitive_context(&None));
    }
}
