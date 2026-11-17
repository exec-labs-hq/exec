pub(super) mod encode;
pub(crate) mod pasteboard_files;
pub(super) mod transcode;

use std::cell::OnceCell;
use std::ffi::c_void;
use std::marker::PhantomData;
use std::ptr;

use core_foundation::base::{CFRelease, CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::data::CFDataRef;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use exec_domain::reliability::ServiceError;

pub(crate) use pasteboard_files::{clipboard_file_paths, clipboard_png_for_import};
pub(crate) use transcode::{downscale_reference, prepare_import_cancellable, TRANSCODE_PERMITS};

#[cfg(test)]
pub(crate) use transcode::prepare_import;

use super::{extension, Raster, RasterError};
use crate::studio::{
    host::errors,
    media_registry::{MAX_FILE_BYTES, MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE},
};

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFAllocatorNull: *const c_void;
    fn CFDataCreateWithBytesNoCopy(
        allocator: *const c_void,
        bytes: *const u8,
        length: isize,
        bytes_deallocator: *const c_void,
    ) -> CFDataRef;
}

#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    static kCGImagePropertyPixelWidth: CFStringRef;
    static kCGImagePropertyPixelHeight: CFStringRef;
    static kCGImagePropertyOrientation: CFStringRef;
    static kCGImagePropertyHasAlpha: CFStringRef;
    static kCGImagePropertyColorModel: CFStringRef;
    static kCGImagePropertyColorModelCMYK: CFStringRef;
    static kCGImageSourceShouldCache: CFStringRef;
    fn CGImageSourceCreateWithData(data: CFDataRef, options: CFDictionaryRef) -> *const c_void;
    fn CGImageSourceGetCount(source: *const c_void) -> usize;
    fn CGImageSourceGetPrimaryImageIndex(source: *const c_void) -> usize;
    fn CGImageSourceCopyPropertiesAtIndex(
        source: *const c_void,
        index: usize,
        options: CFDictionaryRef,
    ) -> CFDictionaryRef;
    fn CGImageSourceGetStatus(source: *const c_void) -> i32;
    fn CGImageSourceGetType(source: *const c_void) -> CFStringRef;
}

pub(super) struct Owned(*const c_void);

impl Owned {
    pub(super) fn new(pointer: *const c_void) -> Result<Self, ServiceError> {
        if pointer.is_null() {
            Err(errors::invalid())
        } else {
            Ok(Self(pointer))
        }
    }

    pub(super) fn as_ptr(&self) -> *const c_void {
        self.0
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        // SAFETY: `Owned::new` rejects null and wraps a +1 Create-rule CoreFoundation object.
        unsafe { CFRelease(self.0) };
    }
}

pub(super) fn should_cache_key() -> CFString {
    // SAFETY: `kCGImageSourceShouldCache` is an immortal ImageIO framework global string.
    unsafe { CFString::wrap_under_get_rule(kCGImageSourceShouldCache) }
}

/// Zero-copy `CGImageSource` tied to the caller's verified byte slice. `raw` is declared before
/// `_data` so `CGImageSourceRef` is released before its backing `CFDataRef` wrapper.
pub(super) struct Source<'a> {
    raw: Owned,
    _data: Owned,
    properties: OnceCell<CFDictionary<CFString, CFType>>,
    _marker: PhantomData<&'a [u8]>,
}

impl<'a> Source<'a> {
    pub(super) fn new(bytes: &'a [u8]) -> Result<Self, RasterError> {
        if bytes.is_empty() {
            return Err(RasterError::UnreadableFile);
        }
        if bytes.len() > MAX_FILE_BYTES {
            return Err(RasterError::FileTooLarge {
                bytes: bytes.len() as u64,
            });
        }
        let fallback = if extension(bytes).is_some() {
            RasterError::UnreadableFile
        } else {
            RasterError::UnsupportedFormat
        };
        let len = isize::try_from(bytes.len()).map_err(|_| RasterError::UnreadableFile)?;
        // SAFETY: `bytes` outlives `Source<'a>` via `_marker`, `len` matches `bytes.len()`, and
        // `kCFAllocatorNull` prevents CoreFoundation from freeing Rust's slice buffer on drop.
        let data_ref = unsafe {
            CFDataCreateWithBytesNoCopy(ptr::null(), bytes.as_ptr(), len, kCFAllocatorNull)
        };
        let data = Owned::new(data_ref.cast()).map_err(|_| RasterError::UnreadableFile)?;
        // SAFETY: `data` is a live `CFDataRef` and `ptr::null()` passes empty options.
        let raw = Owned::new(unsafe { CGImageSourceCreateWithData(data_ref, ptr::null()) })
            .map_err(|_| fallback.clone())?;
        // SAFETY: `raw` is a non-null `CGImageSourceRef`.
        if unsafe { CGImageSourceGetStatus(raw.as_ptr()) } != 0 {
            return Err(fallback);
        }
        Ok(Self {
            raw,
            _data: data,
            properties: OnceCell::new(),
            _marker: PhantomData,
        })
    }

    pub(super) fn as_ptr(&self) -> *const c_void {
        self.raw.as_ptr()
    }

    pub(super) fn primary_index(&self) -> usize {
        // SAFETY: `self.raw` is a live `CGImageSourceRef`.
        let count = unsafe { CGImageSourceGetCount(self.raw.as_ptr()) };
        if count <= 1 {
            return 0;
        }
        // SAFETY: `self.raw` is a live `CGImageSourceRef`.
        let primary = unsafe { CGImageSourceGetPrimaryImageIndex(self.raw.as_ptr()) };
        if primary < count {
            primary
        } else {
            0
        }
    }

    fn properties(&self) -> Result<&CFDictionary<CFString, CFType>, RasterError> {
        if let Some(cached) = self.properties.get() {
            return Ok(cached);
        }
        let options = CFDictionary::from_CFType_pairs(&[(
            should_cache_key().as_CFType(),
            CFBoolean::false_value().as_CFType(),
        )]);
        // SAFETY: `self.raw` is a live `CGImageSourceRef` and `options` is a valid CFDictionary.
        let pointer = unsafe {
            CGImageSourceCopyPropertiesAtIndex(
                self.raw.as_ptr(),
                self.primary_index(),
                options.as_concrete_TypeRef().cast(),
            )
        };
        if pointer.is_null() {
            return Err(RasterError::UnreadableFile);
        }
        // SAFETY: `CGImageSourceCopyPropertiesAtIndex` follows the Create rule (+1 retain).
        let dict = unsafe { CFDictionary::wrap_under_create_rule(pointer) };
        let _ = self.properties.set(dict);
        self.properties.get().ok_or(RasterError::UnreadableFile)
    }

    pub(super) fn dimensions_checked(&self) -> Result<(u64, u64), RasterError> {
        let properties = self.properties()?;
        let width = positive_property(properties, unsafe { kCGImagePropertyPixelWidth })?;
        let height = positive_property(properties, unsafe { kCGImagePropertyPixelHeight })?;
        if width > MAX_IMAGE_SIDE
            || height > MAX_IMAGE_SIDE
            || width.saturating_mul(height) > MAX_IMAGE_PIXELS
        {
            return Err(RasterError::DimensionsTooLarge { width, height });
        }
        Ok((width, height))
    }

    pub(super) fn orientation(&self) -> Option<u32> {
        let properties = self.properties().ok()?;
        // SAFETY: `kCGImagePropertyOrientation` is an immortal ImageIO global string.
        let key = unsafe { CFString::wrap_under_get_rule(kCGImagePropertyOrientation) };
        properties
            .find(&key)
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|number| number.to_i64())
            .filter(|value| (1..=8).contains(value))
            .map(|value| value as u32)
    }

    pub(super) fn has_alpha(&self) -> bool {
        let Ok(properties) = self.properties() else {
            return false;
        };
        // SAFETY: `kCGImagePropertyHasAlpha` is an immortal ImageIO global string.
        let key = unsafe { CFString::wrap_under_get_rule(kCGImagePropertyHasAlpha) };
        properties
            .find(&key)
            .and_then(|value| value.downcast::<CFBoolean>())
            .is_some_and(|flag| flag == CFBoolean::true_value())
    }

    pub(super) fn is_cmyk(&self) -> bool {
        let Ok(properties) = self.properties() else {
            return false;
        };
        // SAFETY: ImageIO color-model keys are immortal framework global strings.
        let key = unsafe { CFString::wrap_under_get_rule(kCGImagePropertyColorModel) };
        let cmyk = unsafe { CFString::wrap_under_get_rule(kCGImagePropertyColorModelCMYK) };
        properties
            .find(&key)
            .and_then(|value| value.downcast::<CFString>())
            .is_some_and(|model| model == cmyk)
    }

    pub(super) fn type_name(&self) -> Result<String, RasterError> {
        // SAFETY: `self.raw` is a live `CGImageSourceRef`; `GetType` follows the Get rule.
        let pointer = unsafe { CGImageSourceGetType(self.raw.as_ptr()) };
        if pointer.is_null() {
            return Err(RasterError::UnsupportedFormat);
        }
        Ok(unsafe { CFString::wrap_under_get_rule(pointer) }.to_string())
    }
}

pub(crate) fn inspect(bytes: &[u8]) -> Result<Raster, ServiceError> {
    let ext = extension(bytes).ok_or_else(errors::invalid)?;
    let source = Source::new(bytes).map_err(legacy_error)?;
    let (width, height) = source.dimensions_checked().map_err(legacy_error)?;
    let expected = source.type_name().map_err(legacy_error)?;
    if !canonical_uti_matches(ext, &expected) {
        return Err(errors::invalid());
    }
    Ok(Raster { ext, width, height })
}

pub(super) fn canonical_uti_matches(ext: &str, uti: &str) -> bool {
    match ext {
        "png" => uti == "public.png",
        "jpg" => uti == "public.jpeg",
        "gif" => uti == "com.compuserve.gif",
        "webp" => matches!(uti, "org.webmproject.webp" | "public.webp"),
        _ => false,
    }
}

fn legacy_error(error: RasterError) -> ServiceError {
    match error {
        RasterError::FileTooLarge { .. } | RasterError::ConvertedTooLarge => errors::too_large(),
        RasterError::Busy => errors::busy(),
        RasterError::Cancelled => errors::unavailable(),
        _ => errors::invalid(),
    }
}

fn positive_property(
    properties: &CFDictionary<CFString, CFType>,
    key: CFStringRef,
) -> Result<u64, RasterError> {
    // SAFETY: Caller passes an immortal ImageIO property key constant.
    let key = unsafe { CFString::wrap_under_get_rule(key) };
    let value = properties
        .find(&key)
        .and_then(|value| value.downcast::<CFNumber>())
        .and_then(|number| number.to_i64())
        .filter(|value| *value >= 1)
        .ok_or(RasterError::UnreadableFile)?;
    Ok(value as u64)
}
