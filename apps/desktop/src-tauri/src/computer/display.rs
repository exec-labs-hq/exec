//! Virtual and secondary display management for isolated computer use.
//!
//! Allocates and manages a headless virtual display (`CGVirtualDisplay`)
//! on macOS so automated agent tasks run on an isolated screen without
//! stealing focus, covering Exec Console, or hijacking the user's mouse.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;

#[cfg(target_os = "macos")]
use core_foundation::base::TCFType;
#[cfg(target_os = "macos")]
use core_foundation::string::CFString;
#[cfg(target_os = "macos")]
use core_graphics::display::CGRect;
#[cfg(target_os = "macos")]
use objc2::{
    msg_send,
    runtime::{AnyClass, AnyObject},
};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayGeometry {
    pub display_id: u32,
    pub is_virtual: bool,
    pub offset_x: f64,
    pub offset_y: f64,
    pub width: f64,
    pub height: f64,
}

impl Default for DisplayGeometry {
    fn default() -> Self {
        Self {
            display_id: 1,
            is_virtual: false,
            offset_x: 0.0,
            offset_y: 0.0,
            width: 1920.0,
            height: 1080.0,
        }
    }
}

#[cfg(target_os = "macos")]
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct CGSize {
    pub width: f64,
    pub height: f64,
}

#[cfg(target_os = "macos")]
unsafe impl objc2::Encode for CGSize {
    const ENCODING: objc2::Encoding = objc2::Encoding::Struct(
        "CGSize",
        &[objc2::Encoding::Double, objc2::Encoding::Double],
    );
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayBounds(display: u32) -> CGRect;
}

#[cfg(target_os = "macos")]
extern "C" {
    static _dispatch_main_q: std::ffi::c_void;
}

#[cfg(target_os = "macos")]
struct RawVirtualDisplay(*mut AnyObject);

#[cfg(target_os = "macos")]
unsafe impl Send for RawVirtualDisplay {}
#[cfg(target_os = "macos")]
unsafe impl Sync for RawVirtualDisplay {}

#[cfg(target_os = "macos")]
impl Drop for RawVirtualDisplay {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _: () = msg_send![self.0, release];
            }
            self.0 = std::ptr::null_mut();
        }
    }
}

pub struct ComputerDisplayManager {
    #[cfg(target_os = "macos")]
    #[allow(dead_code)]
    virtual_display: Mutex<Option<RawVirtualDisplay>>,
    geometry: Mutex<DisplayGeometry>,
}

impl Default for ComputerDisplayManager {
    fn default() -> Self {
        Self::new()
    }
}

impl ComputerDisplayManager {
    pub fn new() -> Self {
        let (virtual_disp, geom) = Self::init_display();
        Self {
            #[cfg(target_os = "macos")]
            virtual_display: Mutex::new(virtual_disp),
            geometry: Mutex::new(geom),
        }
    }

    pub fn geometry(&self) -> DisplayGeometry {
        *self.geometry.lock().unwrap()
    }

    #[cfg(target_os = "macos")]
    fn init_display() -> (Option<RawVirtualDisplay>, DisplayGeometry) {
        if let Some((disp_ptr, geom)) = Self::try_create_virtual_display() {
            eprintln!(
                "[computer-use] Created isolated virtual display ID={} at offset=({}, {}) size={}x{}",
                geom.display_id, geom.offset_x, geom.offset_y, geom.width, geom.height
            );
            return (Some(RawVirtualDisplay(disp_ptr)), geom);
        }

        let main_id = unsafe { CGMainDisplayID() };
        let bounds = unsafe { CGDisplayBounds(main_id) };
        let geom = DisplayGeometry {
            display_id: main_id,
            is_virtual: false,
            offset_x: bounds.origin.x,
            offset_y: bounds.origin.y,
            width: bounds.size.width,
            height: bounds.size.height,
        };
        (None, geom)
    }

    #[cfg(not(target_os = "macos"))]
    fn init_display() -> (Option<()>, DisplayGeometry) {
        (None, DisplayGeometry::default())
    }

    #[cfg(target_os = "macos")]
    fn try_create_virtual_display() -> Option<(*mut AnyObject, DisplayGeometry)> {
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
            let _: () = msg_send![desc, setSerialNum: 0x0001u32];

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
                initWithWidth: 1920usize,
                height: 1080usize,
                refreshRate: 60.0f64
            ];

            let settings: *mut AnyObject = msg_send![settings_cls, new];
            let modes_arr: *mut AnyObject = msg_send![nsarray_cls, arrayWithObject: mode];
            let _: () = msg_send![settings, setModes: modes_arr];
            let _: () = msg_send![mode, release];

            let _: bool = msg_send![disp, applySettings: settings];
            let _: () = msg_send![settings, release];

            let bounds = CGDisplayBounds(display_id);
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_manager_initializes_cleanly() {
        let mgr = ComputerDisplayManager::new();
        let geom = mgr.geometry();
        assert!(geom.width > 0.0);
        assert!(geom.height > 0.0);
        assert!(geom.display_id > 0);
    }
}
