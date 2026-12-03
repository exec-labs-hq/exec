//! What has keyboard focus, as far as dictation needs to know: can it take text, and is it secret?
//!
//! The paste worker checks Accessibility roles and flags, never the field's contents.

/// What the focused element is, for the purpose of pasting into it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Focus {
    /// A text field, text area or similar that takes typed text.
    Editable,
    /// A password field. Never pasted into.
    Secure,
    /// Something focused that does not take text, or a web page with no field focused.
    NotEditable,
    /// A custom view or web container that does not say whether it edits. Never pasted into.
    Unknown,
    /// Nothing is focused, or the app would not say.
    Absent,
}

/// What the accessibility tree said about the focused element.
#[derive(Debug, Clone, Default)]
pub struct Facts {
    pub role: Option<String>,
    pub subrole: Option<String>,
    /// The element can have a text selection, which every text-editing element can.
    pub has_selection: bool,
    /// Its value can be set, which every editable element allows.
    pub value_settable: bool,
}

const EDITABLE_ROLES: &[&str] = &["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"];
/// Containers that custom editors and some web views use, so the role alone proves nothing.
const OPAQUE_ROLES: &[&str] = &[
    "AXGroup",
    "AXUnknown",
    "AXScrollArea",
    "AXLayoutArea",
    "AXSplitGroup",
];
const SECURE: &str = "AXSecureTextField";

/// Decide from the facts. `None` means the app named no focused element.
pub fn classify(facts: Option<&Facts>) -> Focus {
    let Some(facts) = facts else {
        return Focus::Absent;
    };
    let role = facts.role.as_deref();
    if role == Some(SECURE) || facts.subrole.as_deref() == Some(SECURE) {
        return Focus::Secure;
    }
    if role.is_some_and(|role| EDITABLE_ROLES.contains(&role)) {
        return Focus::Editable;
    }
    let says_editable = facts.value_settable || facts.has_selection;
    match role {
        None => Focus::Absent,
        Some(role) if OPAQUE_ROLES.contains(&role) => {
            if says_editable {
                Focus::Editable
            } else {
                Focus::Unknown
            }
        }
        // A web page with no field focused reports the page itself, and a link or label can be
        // selected without being editable, so only a settable value counts for the rest.
        Some(_) if facts.value_settable => Focus::Editable,
        Some(_) => Focus::NotEditable,
    }
}

/// Whether to paste, given what is focused and whether any app holds secure keyboard input.
///
/// Secure input blocks paste even when an accessibility tree still reports an editable field.
/// An unknown field is never enough evidence to paste.
pub fn may_paste(focus: Focus, secure_input: bool) -> bool {
    focus == Focus::Editable && !secure_input
}

fn enable_bounded(set_timeout: impl FnOnce() -> bool, enable: impl FnOnce()) {
    if set_timeout() {
        enable();
    } else {
        tracing::warn!(target: "dictation", "accessibility messaging timeout unavailable");
    }
}

#[cfg(target_os = "macos")]
pub use mac::{
    enable_accessibility, focused_window_title, identity_pid, secure_input_enabled, snapshot,
};
#[cfg(not(target_os = "macos"))]
pub fn snapshot() -> Option<((), Focus)> {
    None
}
#[cfg(not(target_os = "macos"))]
pub fn identity_pid(_: &()) -> Option<i32> {
    None
}
#[cfg(not(target_os = "macos"))]
pub fn enable_accessibility() {}
#[cfg(not(target_os = "macos"))]
pub fn secure_input_enabled() -> bool {
    false
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::c_void;

    use core_foundation::base::{CFType, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::string::{CFString, CFStringRef};
    use objc2_app_kit::NSWorkspace;

    use super::{classify, enable_bounded, Facts, Focus};

    #[derive(PartialEq)]
    pub struct Identity {
        pid: i32,
        element: CFType,
    }

    pub fn identity_pid(identity: &Identity) -> Option<i32> {
        Some(identity.pid)
    }

    type AXUIElementRef = *const c_void;
    type CFTypeRef = *const c_void;

    /// A slow app must not hold a paste up: every call is bounded by this many seconds.
    const TIMEOUT_SECONDS: f32 = 0.25;
    const AX_OK: i32 = 0;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXUIElementCreateSystemWide() -> AXUIElementRef;
        fn AXUIElementGetPid(element: AXUIElementRef, pid: *mut i32) -> i32;
        fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
        fn AXUIElementCopyAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: *mut CFTypeRef,
        ) -> i32;
        fn AXUIElementIsAttributeSettable(
            element: AXUIElementRef,
            attribute: CFStringRef,
            settable: *mut bool,
        ) -> i32;
        fn AXUIElementSetAttributeValue(
            element: AXUIElementRef,
            attribute: CFStringRef,
            value: CFTypeRef,
        ) -> i32;
        fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, seconds: f32) -> i32;
    }

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn IsSecureEventInputEnabled() -> bool;
    }

    pub fn secure_input_enabled() -> bool {
        // SAFETY: a plain query with no arguments.
        unsafe { IsSecureEventInputEnabled() }
    }

    fn owned(element: AXUIElementRef) -> Option<CFType> {
        // SAFETY: the `Create` functions return a +1 reference, adopted here.
        (!element.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(element) })
    }

    fn copy(element: &CFType, name: &str) -> Option<CFType> {
        let key = CFString::new(name);
        let mut value: CFTypeRef = std::ptr::null();
        // SAFETY: `element` is live; on success the copy rule gives ownership of `value`.
        let status = unsafe {
            AXUIElementCopyAttributeValue(
                element.as_CFTypeRef(),
                key.as_concrete_TypeRef(),
                &mut value,
            )
        };
        // SAFETY: a non-null result of a successful copy is owned.
        (status == AX_OK && !value.is_null())
            .then(|| unsafe { CFType::wrap_under_create_rule(value) })
    }

    fn text(element: &CFType, name: &str) -> Option<String> {
        copy(element, name)?
            .downcast::<CFString>()
            .map(|value| value.to_string())
    }

    pub fn focused_window_title(pid: i32) -> Option<String> {
        // SAFETY: the app element and both messaging targets are owned references.
        let app = owned(unsafe { AXUIElementCreateApplication(pid) })?;
        let brief = |element: &CFType| unsafe {
            AXUIElementSetMessagingTimeout(element.as_CFTypeRef(), 0.04) == AX_OK
        };
        let window = brief(&app)
            .then(|| copy(&app, "AXFocusedWindow"))
            .flatten()?;
        brief(&window).then(|| text(&window, "AXTitle")).flatten()
    }

    fn settable(element: &CFType, name: &str) -> bool {
        let key = CFString::new(name);
        let mut settable = false;
        // SAFETY: `element` is live and `settable` is a valid out pointer.
        let status = unsafe {
            AXUIElementIsAttributeSettable(
                element.as_CFTypeRef(),
                key.as_concrete_TypeRef(),
                &mut settable,
            )
        };
        status == AX_OK && settable
    }

    /// The focused element's role and flags, or `None` when the app names none.
    pub fn snapshot() -> Option<(Identity, Focus)> {
        let pid = NSWorkspace::sharedWorkspace()
            .frontmostApplication()?
            .processIdentifier();
        let system = owned(unsafe { AXUIElementCreateSystemWide() })?;
        if !bounded(&system) {
            return None;
        }
        let focused = copy(&system, "AXFocusedUIElement")?;
        if !bounded(&focused) {
            return None;
        }
        let mut owner = 0;
        // SAFETY: focused is retained and owner is a valid out pointer.
        if unsafe { AXUIElementGetPid(focused.as_CFTypeRef(), &mut owner) } != AX_OK || owner != pid
        {
            return None;
        }
        let facts = Facts {
            role: text(&focused, "AXRole"),
            subrole: text(&focused, "AXSubrole"),
            has_selection: copy(&focused, "AXSelectedTextRange").is_some(),
            value_settable: settable(&focused, "AXValue"),
        };
        if copy(&system, "AXFocusedUIElement")? != focused
            || NSWorkspace::sharedWorkspace()
                .frontmostApplication()?
                .processIdentifier()
                != pid
        {
            return None;
        }
        Some((
            Identity {
                pid,
                element: focused,
            },
            classify(Some(&facts)),
        ))
    }

    fn bounded(element: &CFType) -> bool {
        // SAFETY: the retained element is live for this bounded messaging setup.
        unsafe { AXUIElementSetMessagingTimeout(element.as_CFTypeRef(), TIMEOUT_SECONDS) == AX_OK }
    }

    /// Ask the front app to build its accessibility tree. Browsers and Electron apps do not
    /// expose their fields until a client of this kind asks, so the first probe can come back empty.
    /// Only the manual switch is set: the older "enhanced user interface" one also turns off window
    /// animations and snapping in some apps, which is not ours to change.
    pub fn enable_accessibility() {
        let Some(app) = NSWorkspace::sharedWorkspace().frontmostApplication() else {
            return;
        };
        let Some(element) = owned(unsafe { AXUIElementCreateApplication(app.processIdentifier()) })
        else {
            return;
        };
        let key = CFString::new("AXManualAccessibility");
        let on = CFBoolean::true_value();
        enable_bounded(
            || bounded(&element),
            || {
                // SAFETY: retained arguments stay live; apps may refuse this optional switch.
                unsafe {
                    AXUIElementSetAttributeValue(
                        element.as_CFTypeRef(),
                        key.as_concrete_TypeRef(),
                        on.as_CFTypeRef(),
                    );
                }
            },
        );
    }
}

#[cfg(test)]
#[path = "target_tests.rs"]
mod tests;
