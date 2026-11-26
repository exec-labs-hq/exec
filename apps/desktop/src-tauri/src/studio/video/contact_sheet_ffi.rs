//! macOS ImageIO + CoreGraphics FFI bindings for PNG decode, grid render, and JPEG encode.

use std::ffi::c_void;
use std::ptr;

use core_foundation::base::{CFRelease, TCFType};
use core_foundation::data::{CFData, CFDataRef};
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::base::kCGImageAlphaPremultipliedLast;
use core_graphics::geometry::{CGPoint, CGRect, CGSize};

use super::font::stamp_badge;
use super::{ContactSheetError, LabeledFrame, MAX_FRAME_PNG_BYTES, MAX_FRAME_SIDE, PNG_MAGIC};

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFDataCreateMutable(allocator: *const c_void, capacity: isize) -> *mut c_void;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGImageGetWidth(image: *mut c_void) -> usize;
    fn CGImageGetHeight(image: *mut c_void) -> usize;
    fn CGImageRelease(image: *mut c_void);
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: *mut c_void,
        bitmap_info: u32,
    ) -> *mut c_void;
    fn CGContextDrawImage(context: *mut c_void, rect: CGRect, image: *mut c_void);
    fn CGBitmapContextCreateImage(context: *mut c_void) -> *mut c_void;
    fn CGContextRelease(context: *mut c_void);
}

#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    static kCGImageDestinationLossyCompressionQuality: CFStringRef;
    fn CGImageSourceCreateWithData(data: CFDataRef, options: CFDictionaryRef) -> *const c_void;
    fn CGImageSourceCreateImageAtIndex(
        isrc: *const c_void,
        index: usize,
        options: CFDictionaryRef,
    ) -> *mut c_void;
    fn CGImageDestinationCreateWithData(
        data: *mut c_void,
        type_: CFStringRef,
        count: usize,
        options: *const c_void,
    ) -> *mut c_void;
    fn CGImageDestinationAddImage(
        destination: *mut c_void,
        image: *mut c_void,
        properties: *const c_void,
    );
    fn CGImageDestinationFinalize(destination: *mut c_void) -> bool;
}

pub(super) struct OwnedCgImage(pub(super) *mut c_void);
impl Drop for OwnedCgImage {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CGImageRelease(self.0) };
        }
    }
}

pub(super) fn decode_png(bytes: &[u8]) -> Result<(OwnedCgImage, usize, usize), ContactSheetError> {
    if bytes.len() < PNG_MAGIC.len()
        || &bytes[..PNG_MAGIC.len()] != PNG_MAGIC
        || bytes.len() > MAX_FRAME_PNG_BYTES
    {
        return Err(ContactSheetError::InvalidPng("invalid PNG header".into()));
    }
    let cf_data = CFData::from_buffer(bytes);
    let src = unsafe { CGImageSourceCreateWithData(cf_data.as_concrete_TypeRef(), ptr::null()) };
    if src.is_null() {
        return Err(ContactSheetError::InvalidPng("CGImageSource failed".into()));
    }
    let image = unsafe { CGImageSourceCreateImageAtIndex(src, 0, ptr::null()) };
    unsafe { CFRelease(src) };
    if image.is_null() {
        return Err(ContactSheetError::InvalidPng("PNG decode failed".into()));
    }
    let owned = OwnedCgImage(image);
    let (w, h) = unsafe { (CGImageGetWidth(owned.0), CGImageGetHeight(owned.0)) };
    if w == 0 || h == 0 || w > MAX_FRAME_SIDE || h > MAX_FRAME_SIDE {
        return Err(ContactSheetError::InvalidPng(
            "invalid frame dimensions".into(),
        ));
    }
    Ok((owned, w, h))
}

pub(super) fn encode_jpeg(image: *mut c_void, quality: f64) -> Option<Vec<u8>> {
    let key = unsafe { CFString::wrap_under_get_rule(kCGImageDestinationLossyCompressionQuality) };
    let options = CFDictionary::from_CFType_pairs(&[(
        key.as_CFType(),
        CFNumber::from(quality.clamp(0.1, 1.0)).as_CFType(),
    )]);
    let uti = CFString::new("public.jpeg");
    let buf = unsafe { CFDataCreateMutable(ptr::null(), 0) };
    if buf.is_null() {
        return None;
    }
    unsafe {
        let dest = CGImageDestinationCreateWithData(buf, uti.as_concrete_TypeRef(), 1, ptr::null());
        if dest.is_null() {
            CFRelease(buf);
            return None;
        }
        CGImageDestinationAddImage(dest, image, options.as_concrete_TypeRef().cast());
        let ok = CGImageDestinationFinalize(dest);
        CFRelease(dest);
        if !ok {
            CFRelease(buf);
            return None;
        }
        Some(CFData::wrap_under_create_rule(buf.cast()).to_vec())
    }
}

pub(super) struct GridLayout {
    pub(super) cols: usize,
    pub(super) cw: usize,
    pub(super) ch: usize,
    pub(super) pad: usize,
    pub(super) grid_w: usize,
    pub(super) grid_h: usize,
}

pub(super) fn render_grid_cgimage(
    decoded: &[(OwnedCgImage, usize, usize)],
    frames: &[LabeledFrame],
    layout: &GridLayout,
) -> Result<OwnedCgImage, ContactSheetError> {
    let GridLayout {
        cols,
        cw,
        ch,
        pad,
        grid_w,
        grid_h,
    } = *layout;
    let mut rgba = vec![0u8; grid_w * grid_h * 4];
    for px in rgba.as_chunks_mut::<4>().0 {
        *px = [17, 19, 24, 255];
    }
    let space = unsafe { CGColorSpaceCreateDeviceRGB() };
    let ctx = unsafe {
        CGBitmapContextCreate(
            rgba.as_mut_ptr().cast(),
            grid_w,
            grid_h,
            8,
            grid_w * 4,
            space,
            kCGImageAlphaPremultipliedLast,
        )
    };
    unsafe { CGColorSpaceRelease(space) };
    if ctx.is_null() {
        return Err(ContactSheetError::EncodeFailed);
    }
    for (idx, (img, _, _)) in decoded.iter().enumerate() {
        let (col, row) = (idx % cols, idx / cols);
        let cell_x = pad + col * (cw + pad);
        let cell_y = pad + row * (ch + pad);
        let rect = CGRect::new(
            &CGPoint::new(cell_x as f64, (grid_h - (cell_y + ch)) as f64),
            &CGSize::new(cw as f64, ch as f64),
        );
        unsafe { CGContextDrawImage(ctx, rect, img.0) };
    }
    unsafe { CGContextRelease(ctx) };

    for (idx, frame) in frames.iter().enumerate() {
        let (col, row) = (idx % cols, idx / cols);
        stamp_badge(
            &mut rgba,
            grid_w,
            pad + col * (cw + pad),
            pad + row * (ch + pad),
            cw,
            ch,
            &frame.label,
        );
    }
    let space2 = unsafe { CGColorSpaceCreateDeviceRGB() };
    let ctx2 = unsafe {
        CGBitmapContextCreate(
            rgba.as_mut_ptr().cast(),
            grid_w,
            grid_h,
            8,
            grid_w * 4,
            space2,
            kCGImageAlphaPremultipliedLast,
        )
    };
    unsafe { CGColorSpaceRelease(space2) };
    if ctx2.is_null() {
        return Err(ContactSheetError::EncodeFailed);
    }
    let grid_img = OwnedCgImage(unsafe { CGBitmapContextCreateImage(ctx2) });
    unsafe { CGContextRelease(ctx2) };
    (!grid_img.0.is_null())
        .then_some(grid_img)
        .ok_or(ContactSheetError::EncodeFailed)
}
