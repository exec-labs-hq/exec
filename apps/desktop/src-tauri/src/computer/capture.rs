//! macOS native display capture using CoreGraphics and ImageIO.
//!
//! Captures one display's framebuffer and encodes it to JPEG in memory with
//! the ImageIO framework, without third-party image crates.

use super::display::DisplayGeometry;
use super::window::TargetWindow;

#[cfg(target_os = "macos")]
mod native {
    use std::ffi::c_void;
    use std::ptr;

    use core_foundation::base::TCFType;
    use core_foundation::data::CFData;
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::number::CFNumber;
    use core_foundation::string::{CFString, CFStringRef};
    use core_graphics::display::CGRect;

    use super::{DisplayGeometry, TargetWindow};
    use crate::computer::window;

    type CGImageRef = *mut c_void;
    type CGImageDestinationRef = *mut c_void;
    type CFMutableDataRef = *mut c_void;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFDataCreateMutable(allocator: *const c_void, capacity: isize) -> CFMutableDataRef;
        fn CFRelease(cf: *mut c_void);
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGDisplayBounds(display: u32) -> CGRect;
        fn CGWindowListCreateImage(
            screen_bounds: CGRect,
            list_options: u32,
            window_id: u32,
            image_options: u32,
        ) -> CGImageRef;
        fn CGImageRelease(image: CGImageRef);
        fn CGImageGetWidth(image: CGImageRef) -> usize;
        fn CGImageGetHeight(image: CGImageRef) -> usize;
    }

    #[link(name = "ImageIO", kind = "framework")]
    extern "C" {
        static kCGImageDestinationLossyCompressionQuality: CFStringRef;
        fn CGImageDestinationCreateWithData(
            data: CFMutableDataRef,
            type_: CFStringRef,
            count: usize,
            options: *const c_void,
        ) -> CGImageDestinationRef;
        fn CGImageDestinationAddImage(
            dest: CGImageDestinationRef,
            image: CGImageRef,
            properties: *const c_void,
        );
        fn CGImageDestinationFinalize(dest: CGImageDestinationRef) -> bool;
    }

    const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1;
    #[allow(dead_code)] // Used only by the opt-in C0 target-window capture.
    const K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW: u32 = 1 << 3;
    const K_CG_WINDOW_IMAGE_DEFAULT: u32 = 0;
    const K_CG_NULL_WINDOW_ID: u32 = 0;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        #[allow(dead_code)] // Used only by the opt-in C0 target-window capture.
        static CGRectNull: CGRect;
    }

    /// One captured frame. Owns its image and releases it on drop.
    pub struct Frame(CGImageRef);

    // SAFETY: a CGImage is immutable once created and CoreGraphics documents
    // it as safe to use from any thread.
    unsafe impl Send for Frame {}

    impl Drop for Frame {
        fn drop(&mut self) {
            // SAFETY: `self.0` is a non-null image this frame owns (see `capture`).
            unsafe { CGImageRelease(self.0) };
        }
    }

    pub fn capture(geometry: &DisplayGeometry) -> Option<Frame> {
        // SAFETY: CGDisplayBounds accepts any display id and returns an empty
        // rectangle for one that does not exist.
        let mut bounds = unsafe { CGDisplayBounds(geometry.display_id) };
        if bounds.size.width <= 0.0 || bounds.size.height <= 0.0 {
            bounds.origin.x = geometry.offset_x;
            bounds.origin.y = geometry.offset_y;
            bounds.size.width = geometry.width;
            bounds.size.height = geometry.height;
        }
        // SAFETY: plain value arguments; a null result is handled below.
        let image = unsafe {
            CGWindowListCreateImage(
                bounds,
                K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY,
                K_CG_NULL_WINDOW_ID,
                K_CG_WINDOW_IMAGE_DEFAULT,
            )
        };
        (!image.is_null()).then_some(Frame(image))
    }

    /// Capture exactly one revalidated target window for C0 experiments.
    ///
    /// This avoids exposing the complete desktop to a directed-input probe.
    /// It is deliberately unconnected to the live Computer Use frame path.
    #[allow(dead_code)] // Called only by the opt-in C0 native probe.
    pub fn capture_target(target: TargetWindow) -> Option<Frame> {
        if !window::is_current_target(target) {
            return None;
        }
        // SAFETY: CGRectNull asks CoreGraphics to use the target window's
        // bounds. The target window ID was validated immediately above, and a
        // null image is handled below if WindowServer changes concurrently.
        let image = unsafe {
            CGWindowListCreateImage(
                CGRectNull,
                K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW,
                target.window_id(),
                K_CG_WINDOW_IMAGE_DEFAULT,
            )
        };
        (!image.is_null()).then_some(Frame(image))
    }

    impl Frame {
        pub fn dimensions(&self) -> (usize, usize) {
            unsafe { (CGImageGetWidth(self.0), CGImageGetHeight(self.0)) }
        }

        /// Encode as JPEG at `quality`, from 0.0 (smallest) to 1.0 (best).
        pub fn jpeg(&self, quality: f64) -> Option<Vec<u8>> {
            // SAFETY: the key is an immutable CFString constant exported by ImageIO.
            let key = unsafe {
                CFString::wrap_under_get_rule(kCGImageDestinationLossyCompressionQuality)
            };
            let options = CFDictionary::from_CFType_pairs(&[(
                key.as_CFType(),
                CFNumber::from(quality.clamp(0.0, 1.0)).as_CFType(),
            )]);
            let jpeg_type = CFString::new("public.jpeg");
            // SAFETY: a null allocator selects the default one.
            let buffer = unsafe { CFDataCreateMutable(ptr::null(), 0) };
            if buffer.is_null() {
                return None;
            }
            // SAFETY: `buffer` is a live mutable CFData, and `jpeg_type`,
            // `options`, and `self.0` outlive every call. The destination is
            // released exactly once; `buffer` is either released here or
            // handed to `CFData`, which releases it.
            unsafe {
                let destination = CGImageDestinationCreateWithData(
                    buffer,
                    jpeg_type.as_concrete_TypeRef(),
                    1,
                    ptr::null(),
                );
                if destination.is_null() {
                    CFRelease(buffer);
                    return None;
                }
                CGImageDestinationAddImage(
                    destination,
                    self.0,
                    options.as_concrete_TypeRef().cast(),
                );
                let finalized = CGImageDestinationFinalize(destination);
                CFRelease(destination);
                if !finalized {
                    CFRelease(buffer);
                    return None;
                }
                Some(CFData::wrap_under_create_rule(buffer.cast()).to_vec())
            }
        }
    }

    /// Encoding only. Capturing the real screen goes through the system's
    /// screen-capture service, which can stall a test under load; capture is
    /// covered end to end instead.
    #[cfg(test)]
    mod tests {
        use core_graphics::base::kCGImageAlphaPremultipliedLast;
        use core_graphics::color_space::CGColorSpace;
        use core_graphics::context::CGContext;
        use core_graphics::display::{CGPoint, CGSize};
        use foreign_types::ForeignType;

        use super::*;

        /// A detailed image drawn in memory: a grid of varied colors, so a
        /// lower quality visibly shrinks it.
        fn detailed_frame() -> Frame {
            let context = CGContext::create_bitmap_context(
                None,
                256,
                256,
                8,
                0,
                &CGColorSpace::create_device_rgb(),
                kCGImageAlphaPremultipliedLast,
            );
            for cell in 0..(64 * 64) {
                let (x, y) = (f64::from(cell % 64), f64::from(cell / 64));
                let shade = |seed: u32| f64::from((cell * seed + 17) % 251) / 251.0;
                context.set_rgb_fill_color(shade(31), shade(57), shade(97), 1.0);
                context.fill_rect(CGRect::new(
                    &CGPoint::new(x * 4.0, y * 4.0),
                    &CGSize::new(4.0, 4.0),
                ));
            }
            let image = context.create_image().expect("an image from the context");
            let raw = image.as_ptr().cast::<c_void>();
            // The frame takes over the created reference and releases it.
            std::mem::forget(image);
            Frame(raw)
        }

        #[test]
        fn a_frame_encodes_to_jpeg_and_quality_bounds_its_size() {
            let frame = detailed_frame();
            let best = frame.jpeg(1.0).expect("encodes at full quality");
            let small = frame.jpeg(0.1).expect("encodes at low quality");
            assert_eq!(&best[..2], &[0xFF, 0xD8], "a JPEG starts with SOI");
            assert!(small.len() < best.len());
        }
    }
}

#[cfg(target_os = "macos")]
#[allow(unused_imports)] // C0 helpers are intentionally not wired to product paths.
pub use native::{capture, capture_target};

#[cfg(not(target_os = "macos"))]
pub struct Frame;

#[cfg(not(target_os = "macos"))]
impl Frame {
    pub fn dimensions(&self) -> (usize, usize) {
        (0, 0)
    }

    pub fn jpeg(&self, _quality: f64) -> Option<Vec<u8>> {
        None
    }
}

#[cfg(not(target_os = "macos"))]
pub fn capture(_geometry: &DisplayGeometry) -> Option<Frame> {
    None
}

#[cfg(not(target_os = "macos"))]
pub fn capture_target(_target: TargetWindow) -> Option<Frame> {
    None
}
