//! Turns a capture into the picture an agent gets: scaled down, password fields painted black,
//! then encoded as a JPEG small enough for one tool result. All of it stays in memory.
//!
//! Order matters: the secure rectangles are painted into the pixels first and only the painted
//! image is ever encoded, so the unmasked picture is not a thing that can be returned or stored.

use std::ffi::c_void;
use std::ptr;

use base64::Engine;
use core_foundation::base::TCFType;
use core_foundation::data::CFData;
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::geometry::{CGPoint, CGRect, CGSize};
use exec_mcp_protocol::limits::MAX_IMAGE_BYTES;

use super::capture::Image;
use super::display_rect::DisplayRect;
use super::picture::{fit, mask_pixels, PixelRect, RenderedImage};
use super::reading::Rect;

/// Best first. The first that fits `MAX_IMAGE_BYTES` once base64-encoded is used.
pub(in crate::screen) const QUALITIES: [f64; 4] = [0.7, 0.5, 0.35, 0.2];
/// Larger captures are refused: the masked copy is held at full size.
pub(in crate::screen) const MAX_CAPTURE_PIXELS: usize = 32_000_000;
/// `kCGImageAlphaNoneSkipLast`: opaque RGB, no alpha to leak through.
const OPAQUE_RGB: u32 = 5;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFDataCreateMutable(allocator: *const c_void, capacity: isize) -> *mut c_void;
    fn CFRelease(cf: *mut c_void);
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: *mut c_void,
        bitmap_info: u32,
    ) -> *mut c_void;
    fn CGBitmapContextCreateImage(context: *mut c_void) -> *mut c_void;
    #[cfg(test)]
    fn CGBitmapContextGetData(context: *mut c_void) -> *mut u8;
    #[cfg(test)]
    fn CGBitmapContextGetBytesPerRow(context: *mut c_void) -> usize;
    fn CGContextRelease(context: *mut c_void);
    fn CGContextSetInterpolationQuality(context: *mut c_void, quality: i32);
    fn CGContextDrawImage(context: *mut c_void, rect: CGRect, image: *mut c_void);
    fn CGContextSetRGBFillColor(context: *mut c_void, r: f64, g: f64, b: f64, a: f64);
    fn CGContextFillRect(context: *mut c_void, rect: CGRect);
    fn CGImageCreateWithImageInRect(image: *mut c_void, rect: CGRect) -> *mut c_void;
    fn CGImageGetWidth(image: *mut c_void) -> usize;
    fn CGImageGetHeight(image: *mut c_void) -> usize;
    fn CGImageRetain(image: *mut c_void) -> *mut c_void;
    fn CGImageRelease(image: *mut c_void);
}

#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    static kCGImageDestinationLossyCompressionQuality: CFStringRef;
    fn CGImageDestinationCreateWithData(
        data: *mut c_void,
        type_: CFStringRef,
        count: usize,
        options: *const c_void,
    ) -> *mut c_void;
    fn CGImageDestinationAddImage(dest: *mut c_void, image: *mut c_void, properties: *const c_void);
    fn CGImageDestinationFinalize(dest: *mut c_void) -> bool;
}

/// An owned CGImage reference, released on drop.
pub(in crate::screen) struct Img(pub(in crate::screen) *mut c_void);

impl Img {
    pub(in crate::screen) fn crop(&self, rect: CGRect) -> Option<Self> {
        // SAFETY: self owns the live source and CoreGraphics returns a new owned image.
        let cropped = unsafe { CGImageCreateWithImageInRect(self.0, rect) };
        (!cropped.is_null()).then(|| Self(cropped))
    }
}

impl Drop for Img {
    fn drop(&mut self) {
        // SAFETY: `self.0` is a CGImage this value owns one reference to.
        unsafe { CGImageRelease(self.0) };
    }
}

/// An owned bitmap context, released on drop.
pub(in crate::screen) struct Bitmap(pub(in crate::screen) *mut c_void);

impl Drop for Bitmap {
    fn drop(&mut self) {
        // SAFETY: `self.0` is a CGBitmapContext this value owns.
        unsafe { CGContextRelease(self.0) };
    }
}

/// A reference of its own to a capture's pixels, and their width and height.
pub(in crate::screen) fn own(image: &Image) -> (Img, usize, usize) {
    // SAFETY: the pointer is a live CGImage; `CGImageRetain` gives the result its own reference.
    let source =
        Img(unsafe { CGImageRetain(objc2::rc::Retained::as_ptr(&image.0) as *mut c_void) });
    // SAFETY: `source` is a live CGImage.
    let (width, height) = unsafe { (CGImageGetWidth(source.0), CGImageGetHeight(source.0)) };
    (source, width, height)
}

/// Mask, scale and encode a capture of `display`.
pub fn render(
    image: Image,
    display: DisplayRect,
    secure: &[Rect],
) -> Result<RenderedImage, String> {
    let (source, full_w, full_h) = own(&image);
    if full_w
        .checked_mul(full_h)
        .is_none_or(|n| n > MAX_CAPTURE_PIXELS)
    {
        return Err("The screen is too large to look at safely.".to_owned());
    }
    let (width, height) =
        fit(full_w, full_h).ok_or_else(|| "The screen picture was empty.".to_owned())?;
    // Fields are painted on the capture's own pixels, then the result is scaled down, so the
    // resampling never sees the unmasked field.
    let masks = mask_pixels(secure, display, full_w, full_h)?;
    let painted = masked_scaled(&source, (full_w, full_h), (width, height), &masks)?;
    drop(source);
    drop(image);
    let data = QUALITIES
        .iter()
        .filter_map(|quality| jpeg(&painted, *quality))
        .map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes))
        .find(|data| data.len() <= MAX_IMAGE_BYTES)
        .ok_or_else(|| "The screen picture was too large to return.".to_owned())?;
    Ok(RenderedImage {
        mime_type: "image/jpeg".to_owned(),
        data,
        width,
        height,
    })
}

/// `source` with `masks` (in its own pixels) painted black, then scaled to `to`.
fn masked_scaled(
    source: &Img,
    from: (usize, usize),
    to: (usize, usize),
    masks: &[PixelRect],
) -> Result<Img, String> {
    let full = compose(source, from.0, from.1, masks)?;
    let flat = image_of(&full)?;
    drop(full);
    if from == to {
        return Ok(flat);
    }
    image_of(&compose(&flat, to.0, to.1, &[])?)
}

pub(in crate::screen) fn image_of(context: &Bitmap) -> Result<Img, String> {
    // SAFETY: `context` is a live bitmap context; the image is a copy with its own reference.
    let image = Img(unsafe { CGBitmapContextCreateImage(context.0) });
    if image.0.is_null() {
        return Err("The screen picture could not be prepared.".to_owned());
    }
    Ok(image)
}

/// `source` drawn at `width` x `height` with `masks` filled black on top.
pub(in crate::screen) fn compose(
    source: &Img,
    width: usize,
    height: usize,
    masks: &[PixelRect],
) -> Result<Bitmap, String> {
    // SAFETY: plain CoreGraphics calls on objects created and checked here.
    unsafe {
        let space = CGColorSpaceCreateDeviceRGB();
        if space.is_null() {
            return Err("The screen picture could not be prepared.".to_owned());
        }
        let context =
            CGBitmapContextCreate(ptr::null_mut(), width, height, 8, 0, space, OPAQUE_RGB);
        CGColorSpaceRelease(space);
        if context.is_null() {
            return Err("The screen picture could not be prepared.".to_owned());
        }
        let context = Bitmap(context);
        CGContextSetInterpolationQuality(context.0, 3); // high
        CGContextDrawImage(
            context.0,
            CGRect::new(
                &CGPoint::new(0.0, 0.0),
                &CGSize::new(width as f64, height as f64),
            ),
            source.0,
        );
        CGContextSetRGBFillColor(context.0, 0.0, 0.0, 0.0, 1.0);
        for mask in masks {
            // Pixel rects are from the top; the bitmap's origin is the bottom-left.
            CGContextFillRect(
                context.0,
                CGRect::new(
                    &CGPoint::new(mask.x as f64, (height - mask.y - mask.height) as f64),
                    &CGSize::new(mask.width as f64, mask.height as f64),
                ),
            );
        }
        Ok(context)
    }
}

pub(in crate::screen) fn jpeg(image: &Img, quality: f64) -> Option<Vec<u8>> {
    // SAFETY: the key is an immutable CFString constant exported by ImageIO.
    let key = unsafe { CFString::wrap_under_get_rule(kCGImageDestinationLossyCompressionQuality) };
    let options = CFDictionary::from_CFType_pairs(&[(
        key.as_CFType(),
        CFNumber::from(quality.clamp(0.0, 1.0)).as_CFType(),
    )]);
    let kind = CFString::new("public.jpeg");
    // SAFETY: a null allocator selects the default one.
    let buffer = unsafe { CFDataCreateMutable(ptr::null(), 0) };
    if buffer.is_null() {
        return None;
    }
    // SAFETY: `buffer`, `kind`, `options` and `image` outlive every call; the destination is
    // released once, and `buffer` is released here or handed to `CFData`, which releases it.
    unsafe {
        let destination =
            CGImageDestinationCreateWithData(buffer, kind.as_concrete_TypeRef(), 1, ptr::null());
        if destination.is_null() {
            CFRelease(buffer);
            return None;
        }
        CGImageDestinationAddImage(destination, image.0, options.as_concrete_TypeRef().cast());
        let finalized = CGImageDestinationFinalize(destination);
        CFRelease(destination);
        if !finalized {
            CFRelease(buffer);
            return None;
        }
        Some(CFData::wrap_under_create_rule(buffer.cast()).to_vec())
    }
}

#[cfg(test)]
#[path = "render_tests.rs"]
mod tests;
