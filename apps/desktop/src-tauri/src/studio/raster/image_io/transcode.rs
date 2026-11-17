//! Upright ImageIO normalization for HEIC/HEIF/AVIF/TIFF/BMP, EXIF-rotated rasters, CMYK, and AI refs.
use std::borrow::Cow;
use std::ffi::c_void;
use std::ptr;
use std::sync::Mutex;

use core_foundation::base::{CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::base::{kCGImageAlphaNoneSkipLast, kCGImageAlphaPremultipliedLast};
use core_graphics::geometry::{CGPoint, CGRect, CGSize};
use exec_domain::reliability::ServiceError;

use super::{canonical_uti_matches, encode, should_cache_key, Owned, RasterError, Source};
use crate::studio::{
    host::errors,
    media_registry::{MAX_FILE_BYTES, MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE},
    raster::extension,
};

/// Async semaphore acquired before `spawn_blocking` so queued transcodes cancel immediately and
/// never pin blocking pool threads while keeping peak decoded pixel memory bounded to one image.
pub(crate) static TRANSCODE_PERMITS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

// Poison-immune fallback for synchronous callers (including parallel unit tests).
static SYNC_SERIALIZE: Mutex<()> = Mutex::new(());

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    static kCGColorSpaceSRGB: CFStringRef;
    fn CGColorSpaceCreateWithName(name: CFStringRef) -> *mut c_void;
    fn CGImageGetWidth(image: *mut c_void) -> usize;
    fn CGImageGetHeight(image: *mut c_void) -> usize;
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
}

#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    static kCGImageSourceCreateThumbnailFromImageAlways: CFStringRef;
    static kCGImageSourceCreateThumbnailWithTransform: CFStringRef;
    static kCGImageSourceThumbnailMaxPixelSize: CFStringRef;
    fn CGImageSourceCreateThumbnailAtIndex(
        source: *const c_void,
        index: usize,
        options: CFDictionaryRef,
    ) -> *const c_void;
}

fn is_transcodable_uti(uti: &str) -> bool {
    matches!(
        uti,
        "public.heic"
            | "public.heif"
            | "public.heics"
            | "org.mpeg.heic"
            | "org.mpeg.heif"
            | "public.avif"
            | "public.tiff"
            | "com.microsoft.bmp"
            | "public.bmp"
    )
}

fn is_lossless_uti(uti: &str) -> bool {
    matches!(uti, "public.tiff" | "com.microsoft.bmp" | "public.bmp")
}

fn create_upright_cgimage(source: &Source<'_>, max_pixel_size: u64) -> Result<Owned, RasterError> {
    // SAFETY: ImageIO thumbnail option keys are immortal framework global strings.
    let always =
        unsafe { CFString::wrap_under_get_rule(kCGImageSourceCreateThumbnailFromImageAlways) };
    let transform =
        unsafe { CFString::wrap_under_get_rule(kCGImageSourceCreateThumbnailWithTransform) };
    let max_px = unsafe { CFString::wrap_under_get_rule(kCGImageSourceThumbnailMaxPixelSize) };
    let edge = CFNumber::from(max_pixel_size.clamp(1, MAX_IMAGE_SIDE) as i64);
    let options = CFDictionary::<CFString, CFType>::from_CFType_pairs(&[
        (should_cache_key(), CFBoolean::false_value().as_CFType()),
        (always, CFBoolean::true_value().as_CFType()),
        (transform, CFBoolean::true_value().as_CFType()),
        (max_px, edge.as_CFType()),
    ]);
    // SAFETY: `source` and `options` are live CoreFoundation objects; `CreateThumbnail` is +1 Create rule.
    let pointer = unsafe {
        CGImageSourceCreateThumbnailAtIndex(
            source.as_ptr(),
            source.primary_index(),
            options.as_concrete_TypeRef().cast(),
        )
    };
    Owned::new(pointer).map_err(|_| RasterError::UnreadableFile)
}

fn convert_to_srgb(image: &Owned, has_alpha: bool) -> Result<Owned, RasterError> {
    // SAFETY: `image` is a live `CGImageRef`.
    let (width, height) = unsafe {
        (
            CGImageGetWidth(image.as_ptr().cast_mut()),
            CGImageGetHeight(image.as_ptr().cast_mut()),
        )
    };
    if width == 0
        || height == 0
        || (width as u64) > MAX_IMAGE_SIDE
        || (height as u64) > MAX_IMAGE_SIDE
        || (width as u64).saturating_mul(height as u64) > MAX_IMAGE_PIXELS
    {
        return Err(RasterError::UnreadableFile);
    }
    let stride = width.checked_mul(4).ok_or(RasterError::UnreadableFile)?;
    // SAFETY: `kCGColorSpaceSRGB` is an immortal CoreGraphics global string; Create rule (+1).
    let space = Owned::new(unsafe { CGColorSpaceCreateWithName(kCGColorSpaceSRGB).cast_const() })
        .map_err(|_| RasterError::UnreadableFile)?;
    let alpha = if has_alpha {
        kCGImageAlphaPremultipliedLast
    } else {
        kCGImageAlphaNoneSkipLast
    };
    // SAFETY: Null `data` asks CoreGraphics to allocate and own the bitmap buffer for `width x height`.
    let ctx = Owned::new(unsafe {
        CGBitmapContextCreate(
            ptr::null_mut(),
            width,
            height,
            8,
            stride,
            space.as_ptr().cast_mut(),
            alpha,
        )
        .cast_const()
    })
    .map_err(|_| RasterError::UnreadableFile)?;
    let rect = CGRect::new(
        &CGPoint::new(0.0, 0.0),
        &CGSize::new(width as f64, height as f64),
    );
    // SAFETY: `ctx` and `image` are live CoreGraphics objects; ColorSync converts CMYK to sRGB.
    let out = unsafe {
        CGContextDrawImage(ctx.as_ptr().cast_mut(), rect, image.as_ptr().cast_mut());
        CGBitmapContextCreateImage(ctx.as_ptr().cast_mut()).cast_const()
    };
    Owned::new(out).map_err(|_| RasterError::UnreadableFile)
}

fn encode_jpeg_within_limit(
    image: *const c_void,
    limit: usize,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<Vec<u8>, RasterError> {
    match encode::cgimage(image, "public.jpeg", Some(0.92), limit, cancelled) {
        Ok(bytes) => Ok(bytes),
        Err(RasterError::ConvertedTooLarge) => {
            encode::cgimage(image, "public.jpeg", Some(0.82), limit, cancelled)
        }
        Err(other) => Err(other),
    }
}

fn encode_normalized(
    image: &Owned,
    prefer_png: bool,
    has_alpha: bool,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<Vec<u8>, RasterError> {
    if prefer_png {
        match encode::cgimage(
            image.as_ptr(),
            "public.png",
            None,
            MAX_FILE_BYTES,
            cancelled,
        ) {
            Ok(png) => Ok(png),
            Err(RasterError::ConvertedTooLarge) if !has_alpha => {
                encode_jpeg_within_limit(image.as_ptr(), MAX_FILE_BYTES, cancelled)
            }
            Err(error) => Err(error),
        }
    } else {
        encode_jpeg_within_limit(image.as_ptr(), MAX_FILE_BYTES, cancelled)
    }
}

#[cfg(test)]
pub(crate) fn prepare_import(bytes: &[u8]) -> Result<Cow<'_, [u8]>, RasterError> {
    prepare_import_cancellable(bytes, &|| false)
}

pub(crate) fn prepare_import_cancellable<'a>(
    bytes: &'a [u8],
    cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<Cow<'a, [u8]>, RasterError> {
    if cancelled() {
        return Err(RasterError::Cancelled);
    }
    if let Some(ext) = extension(bytes) {
        let source = Source::new(bytes)?;
        let (width, height) = source.dimensions_checked()?;
        let uti = source.type_name()?;
        if !canonical_uti_matches(ext, &uti) {
            return Err(RasterError::UnreadableFile);
        }
        let rotated =
            matches!(ext, "jpg" | "png" | "webp") && matches!(source.orientation(), Some(2..=8));
        let cmyk = ext == "jpg" && source.is_cmyk();
        if !rotated && !cmyk {
            return Ok(Cow::Borrowed(bytes));
        }
        let has_alpha = source.has_alpha();
        let _guard = SYNC_SERIALIZE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if cancelled() {
            return Err(RasterError::Cancelled);
        }
        let mut image = create_upright_cgimage(&source, width.max(height))?;
        if cmyk {
            image = convert_to_srgb(&image, false)?;
        }
        let encoded = encode_normalized(&image, ext != "jpg", has_alpha, cancelled)?;
        return Ok(Cow::Owned(encoded));
    }

    let source = Source::new(bytes)?;
    let uti = source.type_name()?;
    if !is_transcodable_uti(&uti) {
        return Err(RasterError::UnsupportedFormat);
    }
    let (width, height) = source.dimensions_checked()?;
    let has_alpha = source.has_alpha();
    let cmyk = source.is_cmyk();
    let prefer_png = has_alpha || is_lossless_uti(&uti);

    let _guard = SYNC_SERIALIZE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if cancelled() {
        return Err(RasterError::Cancelled);
    }
    let mut image = create_upright_cgimage(&source, width.max(height))?;
    if cmyk {
        image = convert_to_srgb(&image, has_alpha)?;
    }
    let encoded = encode_normalized(&image, prefer_png, has_alpha, cancelled)?;
    Ok(Cow::Owned(encoded))
}

pub(crate) fn downscale_reference(
    bytes: &[u8],
    max_bytes: usize,
) -> Result<(Vec<u8>, &'static str), ServiceError> {
    let source = Source::new(bytes).map_err(|_| errors::invalid())?;
    let (width, height) = source.dimensions_checked().map_err(|_| errors::invalid())?;
    let has_alpha = source.has_alpha();
    let cmyk = source.is_cmyk();
    let max_native = width.max(height);
    let _guard = SYNC_SERIALIZE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let never = || false;

    for (edge, quality) in [(2048_u64, 0.86), (1536, 0.82), (1024, 0.76)] {
        let mut image =
            create_upright_cgimage(&source, edge.min(max_native)).map_err(|_| errors::invalid())?;
        if cmyk {
            image = convert_to_srgb(&image, has_alpha).map_err(|_| errors::invalid())?;
        }
        if has_alpha {
            if let Ok(png) = encode::cgimage(image.as_ptr(), "public.png", None, max_bytes, &never)
            {
                return Ok((png, "image/png"));
            }
        }
        if let Ok(jpeg) = encode::cgimage(
            image.as_ptr(),
            "public.jpeg",
            Some(quality),
            max_bytes,
            &never,
        ) {
            return Ok((jpeg, "image/jpeg"));
        }
    }
    Err(errors::too_large())
}
