//! permissions.rs — macOS privacy-grant helpers for the onboarding ladder.
//! What: turns the wizard's permission buttons into a real action — deep-links
//! straight to the exact System Settings ▸ Privacy pane for a given grant — and
//! peeks at whether Screen Recording is already on, so the ladder can flip that
//! row green the moment the user grants it.
//! Why: before this, the buttons only opened the console's read-only health page,
//! so a new user had no way to actually reach the toggle. The agent is dead
//! without Microphone + Accessibility, so landing the user on the exact switch,
//! fast, is the whole job of onboarding step 2.
//! How it fits: main.rs registers the `open_permission` command (called by the
//! wizard through ui/shared/ipc.ts); context/focused_app.rs calls
//! `preflight_screen` on each poll so perms:changed carries a real screen value
//! next to the accessibility one it already reports.
//!
//! Plain English: macOS keeps a private list of which apps may use the mic, may
//! control the computer ("accessibility"), and may record the screen. A key
//! quirk: an app only APPEARS in the Accessibility / Screen Recording list once
//! it has *asked* for that permission — so we must call the system's "request"
//! function (which pops the consent prompt and registers us), not merely open
//! the pane. The app can never flip the switch itself — only the user can — so
//! after asking we just watch the list and flip the row green when it lands.

use std::ffi::{c_void, CString};
use std::os::raw::c_char;

use core_foundation::base::TCFType;
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::access::ScreenCaptureAccess;

// FFI into macOS's Accessibility (AX) API. `AXIsProcessTrustedWithOptions` both
// reports whether we may control the computer AND — when passed the prompt
// option — shows the consent dialog, which is what actually REGISTERS the app in
// System Settings ▸ Accessibility. Without it, a deep-link lands on a pane that
// doesn't list the app, so there is nothing for the user to switch on.
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: CFStringRef;
    fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> core_foundation::base::Boolean;
}

// FFI into the Objective-C runtime + AVFoundation for the microphone grant.
// There is no C-callable mic check, so we message the `AVCaptureDevice` class
// directly — the same thin-binding approach the event tap uses (no heavyweight
// objc crate). We only READ the status (a pure query: no prompt, no capture),
// which is why this is safe to poll once per second.
//
// Plain English: `objc_getClass`/`sel_registerName`/`objc_msgSend` are how you
// call an Objective-C method from Rust — look up the class by name, look up the
// method by name, then send the message. `AVMediaTypeAudio` is a system text
// constant meaning "the microphone".
#[link(name = "objc", kind = "dylib")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *const c_void;
    fn sel_registerName(name: *const c_char) -> *const c_void;
    fn objc_msgSend();
}

#[link(name = "AVFoundation", kind = "framework")]
extern "C" {
    static AVMediaTypeAudio: *const c_void;
}

// --- deep links ------------------------------------------------------------------

/// Map a grant key to its System Settings anchor. The `x-apple.systempreferences:`
/// URL scheme opens System Settings; the `Privacy_*` fragment selects the exact
/// list inside the Privacy & Security pane. These three anchors are stable across
/// macOS Ventura–Sequoia (all hosted by the same `com.apple.preference.security`).
fn pane_url(perm: &str) -> Option<&'static str> {
    match perm {
        "mic" => Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"),
        "accessibility" => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        }
        "screen" => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        }
        _ => None,
    }
}

/// Open System Settings on the Privacy pane for `perm` (`"mic"` |
/// `"accessibility"` | `"screen"`). Best-effort: an unknown key or a failed
/// spawn is logged and swallowed — a dud deep-link must never take down the
/// wizard. Uses the plain `open` tool (no shell plugin) so it needs no extra
/// capability grant, matching the rest of the app's command surface.
pub fn open_settings(perm: &str) -> Result<(), crate::reliability::ServiceError> {
    let Some(url) = pane_url(perm) else {
        return Err(crate::reliability::ServiceError::new(
            "invalid_input",
            "The requested permission is not supported.",
            false,
        ));
    };
    let mut child = std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map_err(|_| {
            crate::reliability::ServiceError::new(
                "unavailable",
                "System Settings could not be opened.",
                true,
            )
        })?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) | Err(_) => {
                return Err(crate::reliability::ServiceError::new(
                    "unavailable",
                    "System Settings could not be opened.",
                    true,
                ));
            }
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(crate::reliability::ServiceError::new(
                    "timed_out",
                    "System Settings did not respond in time.",
                    true,
                ));
            }
        }
    }
}

// --- detection -------------------------------------------------------------------

/// Read whether Screen Recording is already granted — preflight only, so it
/// never shows a prompt or opens a window (safe to call once per second from the
/// focused-app poll). `Some(true/false)` is the OS answer; the mic grant has no
/// equally cheap peek (it needs an AVFoundation probe), so that one stays
/// unobservable (`None`) and the mic prompt fires when execd first captures.
pub fn preflight_screen() -> Option<bool> {
    // `ScreenCaptureAccess` is a zero-field marker; the value is the type name.
    Some(ScreenCaptureAccess.preflight())
}

/// Read the microphone authorization status, mapped to the tri-state the UI
/// uses. Pure query — never prompts or opens the mic, so it is safe to poll.
/// macOS attributes the mic grant to the app bundle, which the execd sidecar (a
/// child process) inherits, so the host's answer is the meaningful one.
///   authorized (3)             → `Some(true)`
///   denied (2) / restricted (1)→ `Some(false)`
///   notDetermined (0)          → `None` (never asked; the real prompt fires
///                                 when execd first captures in the next step)
pub fn preflight_mic() -> Option<bool> {
    // SAFETY: one Objective-C class message with a stable, documented signature
    // (`+[AVCaptureDevice authorizationStatusForMediaType:]` → NSInteger). We
    // build the class + selector by name and pass the framework's own
    // `AVMediaTypeAudio` constant; nothing here is retained, freed, or mutated.
    unsafe {
        let class_name = CString::new("AVCaptureDevice").ok()?;
        let sel_name = CString::new("authorizationStatusForMediaType:").ok()?;
        let class = objc_getClass(class_name.as_ptr());
        if class.is_null() {
            return None; // framework missing (non-macOS / stripped) — unknown
        }
        let sel = sel_registerName(sel_name.as_ptr());
        // `objc_msgSend` is declared argument-less; transmute it to the concrete
        // signature for THIS call — (class, selector, media-type) → NSInteger.
        // authorizationStatusForMediaType: returns a register-sized integer, so
        // plain objc_msgSend (not the struct-return variant) is correct.
        let msg: extern "C" fn(*const c_void, *const c_void, *const c_void) -> isize =
            std::mem::transmute(objc_msgSend as *const c_void);
        match msg(class, sel, AVMediaTypeAudio) {
            3 => Some(true),
            1 | 2 => Some(false),
            _ => None, // 0 = notDetermined, or any unexpected value = unknown
        }
    }
}

// --- requests --------------------------------------------------------------------

/// Ask macOS for Screen Recording. Unlike a deep-link, this shows the first-run
/// prompt, registers Exec in the Screen Recording list (which is otherwise empty
/// for an app that never asked), and opens the pane itself when access is
/// missing. Already-decided repeat calls just return the answer.
pub fn request_screen() -> bool {
    ScreenCaptureAccess.request()
}

/// Ask macOS to trust us for Accessibility, showing the consent prompt when
/// we're not yet trusted. The prompt is what registers Exec in the Accessibility
/// list and offers an "Open System Settings" button — so it replaces the plain
/// deep-link, which would otherwise land on a pane that doesn't list the app.
/// Returns the current trust state (unused today; the poll confirms the grant).
pub fn request_accessibility() -> bool {
    // SAFETY: a standard AX call — we build the documented options dict (the one
    // prompt key = true) and hand its borrowed ref to the framework, which
    // copies what it needs before returning. `Boolean` is a 1-byte C bool.
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let val = CFBoolean::true_value();
        let opts = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), val.as_CFType())]);
        AXIsProcessTrustedWithOptions(opts.as_concrete_TypeRef()) != 0
    }
}
