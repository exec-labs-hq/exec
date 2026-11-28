use super::*;
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventCreate(source: *const c_void) -> CGEventRef;
}

#[test]
fn other_mouse_button_cancels_a_held_dictation_key() {
    let (tx, rx) = sync_channel(4);
    let config = Arc::new(HotkeyConfig::new(
        super::super::super::chord::TalkKeys::default(),
    ));
    let state = TapState::new(tx, config);
    let mut dictate = state.dictate.borrow_mut();
    dictate.reconfigure(Some(super::super::super::dictate::DictateKey::LeftControl));
    assert_eq!(
        dictate.on_flags(59, 0x0004_0001),
        Some(Gesture::DictateDown)
    );
    drop(dictate);
    unsafe {
        let event = CGEventCreate(std::ptr::null());
        assert!(!event.is_null());
        tap_callback(
            std::ptr::null(),
            25,
            event,
            &state as *const TapState as *mut c_void,
        );
        core_foundation::base::CFRelease(event.cast());
    }
    assert_eq!(rx.try_recv(), Ok(Gesture::DictateAbort));
    assert_eq!(rx.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty));
}
