//! Resolve the logical Command-V shortcut on the current keyboard layout.

pub(super) fn key_for_paste(mut translate: impl FnMut(u16) -> Option<char>) -> Option<u16> {
    (0..128).find(|key| translate(*key) == Some('v'))
}

/// How long the paste waits for the main thread to answer before giving up on pasting.
#[cfg(target_os = "macos")]
const MAIN_THREAD_WAIT: std::time::Duration = std::time::Duration::from_millis(500);

/// The paste key, read on the main thread. macOS asserts that the Text Input Source calls run
/// there, and calling them from the paste worker aborted the whole app (SIGTRAP) on release.
#[cfg(target_os = "macos")]
pub(super) fn on_main_thread(app: &tauri::AppHandle) -> Option<u16> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let _ = tx.send(active_paste_key());
    })
    .ok()?;
    match rx.recv_timeout(MAIN_THREAD_WAIT) {
        Ok(key) => key,
        Err(_) => {
            tracing::warn!(target: "dictation", "paste key lookup timed out");
            None
        }
    }
}

#[cfg(target_os = "macos")]
fn active_paste_key() -> Option<u16> {
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::data::CFData;
    use core_foundation::string::CFStringRef;
    use std::ffi::c_void;

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn TISCopyCurrentKeyboardLayoutInputSource() -> *const c_void;
        fn TISGetInputSourceProperty(source: *const c_void, key: CFStringRef) -> *const c_void;
        static kTISPropertyUnicodeKeyLayoutData: CFStringRef;
        fn LMGetKbdType() -> u8;
        fn UCKeyTranslate(
            layout: *const c_void,
            key: u16,
            action: u16,
            modifiers: u32,
            keyboard: u32,
            options: u32,
            dead: *mut u32,
            capacity: usize,
            length: *mut usize,
            output: *mut u16,
        ) -> i32;
    }
    // SAFETY: Copy returns an owned source, retained while its layout property is read.
    let source = unsafe { TISCopyCurrentKeyboardLayoutInputSource() };
    if source.is_null() {
        return None;
    }
    let source = unsafe { CFType::wrap_under_create_rule(source) };
    let property = unsafe {
        TISGetInputSourceProperty(source.as_CFTypeRef(), kTISPropertyUnicodeKeyLayoutData)
    };
    if property.is_null() {
        return None;
    }
    let data = unsafe { CFType::wrap_under_get_rule(property) }.downcast::<CFData>()?;
    if data.is_empty() {
        return None;
    }
    let keyboard = unsafe { LMGetKbdType() } as u32;
    key_for_paste(|key| {
        let mut dead = 0;
        let mut length = 0;
        let mut output = [0_u16; 4];
        // Carbon modifier flags are shifted right by eight: cmdKey >> 8 = 1.
        // Disable dead keys and require a single v, never a physical fallback.
        let status = unsafe {
            UCKeyTranslate(
                data.bytes().as_ptr().cast(),
                key,
                0,
                1,
                keyboard,
                1,
                &mut dead,
                output.len(),
                &mut length,
                output.as_mut_ptr(),
            )
        };
        (status == 0 && length == 1 && dead == 0)
            .then(|| char::from_u32(output[0] as u32))
            .flatten()
    })
}
