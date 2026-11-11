//! Create an extended agent display, even when macOS restores a mirror setting.

use core_foundation::{base::TCFType, string::CFString};
use core_graphics::display::CGConfigureOption;
use core_graphics::display::CGDisplay;
use objc2::{
    msg_send,
    runtime::{AnyClass, AnyObject},
};

use super::{identity, DisplayGeometry};

#[repr(C)]
#[derive(Clone, Copy)]
struct CGSize {
    width: f64,
    height: f64,
}

unsafe impl objc2::Encode for CGSize {
    const ENCODING: objc2::Encoding = objc2::Encoding::Struct(
        "CGSize",
        &[objc2::Encoding::Double, objc2::Encoding::Double],
    );
}

extern "C" {
    static _dispatch_main_q: std::ffi::c_void;
}

// Scope the change to this login session and this owned display. Never change
// the physical display's mode, origin or permanent configuration.
pub(crate) fn extend_display(display_id: u32) -> Result<(), i32> {
    let display = CGDisplay::new(display_id);
    if !display.is_online() {
        return Err(1001); // kCGErrorCannotComplete: WindowServer is configuring it.
    }
    if display.is_active() && !display.is_in_mirror_set() {
        return Ok(());
    }
    let config = display.begin_configuration()?;
    if let Err(code) = display.configure_display_mirror_of_display(&config, &CGDisplay::new(0)) {
        let _ = display.cancel_configuration(&config);
        return Err(code);
    }
    display.complete_configuration(&config, CGConfigureOption::ConfigureForSession)
}

pub(super) fn create() -> Option<(*mut AnyObject, DisplayGeometry)> {
    // A prior process can leave its identity registered with WindowServer. Reusing
    // the former fixed serial makes initWithDescriptor fail even for a new owner.
    let existing: Vec<u32> = CGDisplay::active_displays()
        .ok()?
        .into_iter()
        .map(|id| CGDisplay::new(id).serial_number())
        .collect();
    let serial = identity::choose(&existing, uuid::Uuid::new_v4().as_u128() as u32)?;
    unsafe {
        let desc_cls = AnyClass::get(c"CGVirtualDisplayDescriptor")?;
        let disp_cls = AnyClass::get(c"CGVirtualDisplay")?;
        let mode_cls = AnyClass::get(c"CGVirtualDisplayMode")?;
        let settings_cls = AnyClass::get(c"CGVirtualDisplaySettings")?;
        let nsarray_cls = AnyClass::get(c"NSArray")?;

        let desc: *mut AnyObject = msg_send![desc_cls, new];
        if desc.is_null() {
            return None;
        }

        let queue_ptr = std::ptr::addr_of!(_dispatch_main_q) as *mut std::ffi::c_void;
        let _: () = msg_send![desc, setDispatchQueue: queue_ptr];

        let name = CFString::new("Exec Agent Display");
        let name_ptr = name.as_concrete_TypeRef() as *mut AnyObject;
        let _: () = msg_send![desc, setName: name_ptr];
        let _: () = msg_send![desc, setMaxPixelsWide: 1920u32];
        let _: () = msg_send![desc, setMaxPixelsHigh: 1080u32];
        let size = CGSize {
            width: 400.0,
            height: 250.0,
        };
        let _: () = msg_send![desc, setSizeInMillimeters: size];
        let _: () = msg_send![desc, setProductID: 0x1234u32];
        let _: () = msg_send![desc, setVendorID: 0x3456u32];
        let _: () = msg_send![desc, setSerialNum: serial];

        let disp_alloc: *mut AnyObject = msg_send![disp_cls, alloc];
        let disp: *mut AnyObject = msg_send![disp_alloc, initWithDescriptor: desc];
        let _: () = msg_send![desc, release];

        if disp.is_null() {
            return None;
        }

        let display_id: u32 = msg_send![disp, displayID];

        let mode_alloc: *mut AnyObject = msg_send![mode_cls, alloc];
        let mode: *mut AnyObject = msg_send![
            mode_alloc,
            initWithWidth: 1920u32,
            height: 1080u32,
            refreshRate: 60.0f64
        ];

        let settings: *mut AnyObject = msg_send![settings_cls, new];
        let modes_arr: *mut AnyObject = msg_send![nsarray_cls, arrayWithObject: mode];
        let _: () = msg_send![settings, setModes: modes_arr];
        let _: () = msg_send![mode, release];

        let applied: bool = msg_send![disp, applySettings: settings];
        let _: () = msg_send![settings, release];

        if !applied {
            let _: () = msg_send![disp, release];
            return None;
        }

        let bounds = CGDisplay::new(display_id).bounds();
        let geom = DisplayGeometry {
            display_id,
            is_virtual: true,
            offset_x: bounds.origin.x,
            offset_y: bounds.origin.y,
            width: bounds.size.width,
            height: bounds.size.height,
        };

        Some((disp, geom))
    }
}
