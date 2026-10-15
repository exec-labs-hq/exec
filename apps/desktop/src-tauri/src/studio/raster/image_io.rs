mod encode;

use std::ffi::c_void;
use std::ptr;
use std::sync::Mutex;

use core_foundation::base::{CFRelease, CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::data::{CFData, CFDataRef};
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use exec_domain::reliability::ServiceError;

use super::{extension, Raster};
use crate::studio::{host::errors, media_registry::MAX_FILE_BYTES};

// A TIFF normalization can decode a full admitted image. Only one can run at a time.
static CLIPBOARD: Mutex<()> = Mutex::new(());

#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    static kCGImagePropertyPixelWidth: CFStringRef;
    static kCGImagePropertyPixelHeight: CFStringRef;
    static kCGImageSourceShouldCache: CFStringRef;
    fn CGImageSourceCreateWithData(data: CFDataRef, options: CFDictionaryRef) -> *const c_void;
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
}
impl Drop for Owned {
    fn drop(&mut self) {
        unsafe {
            CFRelease(self.0);
        }
    }
}

pub(super) struct Source {
    raw: Owned,
    _data: CFData,
}
impl Source {
    fn new(bytes: &[u8]) -> Result<Self, ServiceError> {
        if bytes.is_empty() || bytes.len() > MAX_FILE_BYTES {
            return Err(errors::too_large());
        }
        let data = CFData::from_buffer(bytes);
        let raw = Owned::new(unsafe {
            CGImageSourceCreateWithData(data.as_concrete_TypeRef(), ptr::null())
        })?;
        if unsafe { CGImageSourceGetStatus(raw.0) } != 0 {
            return Err(errors::invalid());
        }
        Ok(Self { raw, _data: data })
    }

    fn dimensions(&self) -> Result<(u64, u64), ServiceError> {
        let cache = unsafe { CFString::wrap_under_get_rule(kCGImageSourceShouldCache) };
        let options = CFDictionary::from_CFType_pairs(&[(
            cache.as_CFType(),
            CFBoolean::false_value().as_CFType(),
        )]);
        let pointer = unsafe {
            CGImageSourceCopyPropertiesAtIndex(self.raw.0, 0, options.as_concrete_TypeRef().cast())
        };
        if pointer.is_null() {
            return Err(errors::invalid());
        }
        let properties: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_create_rule(pointer) };
        let width = property(&properties, unsafe { kCGImagePropertyPixelWidth })?;
        let height = property(&properties, unsafe { kCGImagePropertyPixelHeight })?;
        Ok((width, height))
    }

    fn type_name(&self) -> Result<String, ServiceError> {
        let pointer = unsafe { CGImageSourceGetType(self.raw.0) };
        if pointer.is_null() {
            return Err(errors::invalid());
        }
        Ok(unsafe { CFString::wrap_under_get_rule(pointer) }.to_string())
    }
}

pub(crate) fn inspect(bytes: &[u8]) -> Result<Raster, ServiceError> {
    let ext = extension(bytes).ok_or_else(errors::invalid)?;
    let source = Source::new(bytes)?;
    let (width, height) = source.dimensions()?;
    let expected = source.type_name()?;
    let valid = match ext {
        "png" => expected == "public.png",
        "jpg" => expected == "public.jpeg",
        "gif" => expected == "com.compuserve.gif",
        "webp" => matches!(expected.as_str(), "org.webmproject.webp" | "public.webp"),
        _ => false,
    };
    if !valid {
        return Err(errors::invalid());
    }
    Ok(Raster { ext, width, height })
}

fn property(
    properties: &CFDictionary<CFString, CFType>,
    key: CFStringRef,
) -> Result<u64, ServiceError> {
    let key = unsafe { CFString::wrap_under_get_rule(key) };
    let value = properties
        .find(&key)
        .and_then(|value| value.downcast::<CFNumber>())
        .and_then(|number| number.to_i64())
        .filter(|value| (1..=16_384).contains(value))
        .ok_or_else(errors::invalid)?;
    Ok(value as u64)
}

pub(crate) fn clipboard_png() -> Result<Vec<u8>, ServiceError> {
    let _guard = CLIPBOARD.try_lock().map_err(|_| errors::busy())?;
    objc2::rc::autoreleasepool(|_| {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG, NSPasteboardTypeTIFF};
        let pasteboard = NSPasteboard::generalPasteboard();
        let before = pasteboard.changeCount();
        let (data, png) = if let Some(data) = pasteboard.dataForType(unsafe { NSPasteboardTypePNG })
        {
            (data, true)
        } else {
            (
                pasteboard
                    .dataForType(unsafe { NSPasteboardTypeTIFF })
                    .ok_or_else(errors::invalid)?,
                false,
            )
        };
        if data.is_empty() || data.len() > MAX_FILE_BYTES {
            return Err(errors::too_large());
        }
        let bytes = data.to_vec();
        if before != pasteboard.changeCount() || bytes.len() != data.len() {
            return Err(errors::invalid());
        }
        if png {
            inspect(&bytes)?;
            return Ok(bytes);
        }
        let source = Source::new(&bytes)?;
        if source.type_name()? != "public.tiff" {
            return Err(errors::invalid());
        }
        source.dimensions()?;
        encode::png(&source)
    })
}
