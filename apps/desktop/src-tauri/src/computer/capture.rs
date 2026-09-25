//! macOS native display capture using CoreGraphics and ImageIO.
//!
//! Captures the on-screen display framebuffer and encodes directly to JPEG
//! in-memory via macOS ImageIO framework, bypassing third-party image crates.

#[cfg(target_os = "macos")]
use std::ptr;

#[cfg(target_os = "macos")]
use core_foundation::base::TCFType;
#[cfg(target_os = "macos")]
use core_foundation::data::CFData;
#[cfg(target_os = "macos")]
use core_foundation::string::CFString;
#[cfg(target_os = "macos")]
use core_graphics::display::CGRect;

#[cfg(target_os = "macos")]
type CGImageRef = *mut std::ffi::c_void;
#[cfg(target_os = "macos")]
type CGImageDestinationRef = *mut std::ffi::c_void;
#[cfg(target_os = "macos")]
type CFMutableDataRef = *mut std::ffi::c_void;

#[cfg(target_os = "macos")]
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFDataCreateMutable(allocator: *const std::ffi::c_void, capacity: isize) -> CFMutableDataRef;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayBounds(display: u32) -> CGRect;
    fn CGWindowListCreateImage(
        screen_bounds: CGRect,
        list_options: u32,
        window_id: u32,
        image_options: u32,
    ) -> CGImageRef;
    fn CGImageRelease(image: CGImageRef);
}

#[cfg(target_os = "macos")]
#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    fn CGImageDestinationCreateWithData(
        data: CFMutableDataRef,
        type_: core_foundation::string::CFStringRef,
        count: usize,
        options: *const std::ffi::c_void,
    ) -> CGImageDestinationRef;
    fn CGImageDestinationAddImage(
        dest: CGImageDestinationRef,
        image: CGImageRef,
        properties: *const std::ffi::c_void,
    );
    fn CGImageDestinationFinalize(dest: CGImageDestinationRef) -> bool;
    fn CFRelease(cf: *mut std::ffi::c_void);
}

#[cfg(target_os = "macos")]
const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1;
#[cfg(target_os = "macos")]
const K_CG_WINDOW_IMAGE_DEFAULT: u32 = 0;
#[cfg(target_os = "macos")]
const K_CG_NULL_WINDOW_ID: u32 = 0;

use super::display::DisplayGeometry;

/// Capture the current primary desktop framebuffer as compressed JPEG bytes.
#[cfg(target_os = "macos")]
pub fn capture_desktop_jpeg(geometry: Option<DisplayGeometry>) -> Option<Vec<u8>> {
    let bounds = match geometry {
        Some(geom) => {
            let mut b = unsafe { CGDisplayBounds(geom.display_id) };
            if b.size.width <= 0.0 || b.size.height <= 0.0 {
                b.origin.x = geom.offset_x;
                b.origin.y = geom.offset_y;
                b.size.width = geom.width;
                b.size.height = geom.height;
            }
            b
        }
        None => unsafe { CGDisplayBounds(CGMainDisplayID()) },
    };

    let cg_image = unsafe {
        CGWindowListCreateImage(
            bounds,
            K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY,
            K_CG_NULL_WINDOW_ID,
            K_CG_WINDOW_IMAGE_DEFAULT,
        )
    };

    if cg_image.is_null() {
        return None;
    }

    let jpeg_uti = CFString::new("public.jpeg");
    let mutable_data = unsafe { CFDataCreateMutable(ptr::null(), 0) };
    if mutable_data.is_null() {
        unsafe { CGImageRelease(cg_image) };
        return None;
    }

    let dest = unsafe {
        CGImageDestinationCreateWithData(
            mutable_data,
            jpeg_uti.as_concrete_TypeRef(),
            1,
            ptr::null(),
        )
    };

    if dest.is_null() {
        unsafe {
            CFRelease(mutable_data);
            CGImageRelease(cg_image);
        };
        return None;
    }

    let success = unsafe {
        CGImageDestinationAddImage(dest, cg_image, ptr::null());
        let finalized = CGImageDestinationFinalize(dest);
        CFRelease(dest);
        CGImageRelease(cg_image);
        finalized
    };

    if !success {
        unsafe { CFRelease(mutable_data) };
        return None;
    }

    let cf_data = unsafe { CFData::wrap_under_create_rule(mutable_data as _) };
    Some(cf_data.to_vec())
}

#[cfg(not(target_os = "macos"))]
pub fn capture_desktop_jpeg(_geometry: Option<DisplayGeometry>) -> Option<Vec<u8>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(target_os = "macos")]
    fn capture_does_not_panic() {
        let res = capture_desktop_jpeg(None);
        assert!(res.is_some(), "desktop capture should succeed on macOS");
    }
}
