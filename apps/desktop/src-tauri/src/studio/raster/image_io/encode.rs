//! ImageIO output callback enforces byte ceilings and cancellation without panicking across FFI.
use std::ffi::c_void;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use core_foundation::base::{CFType, TCFType};
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};

use super::{Owned, RasterError, Source};
use crate::studio::media_registry::MAX_FILE_BYTES;

#[repr(C)]
struct Callbacks {
    put_bytes: Option<unsafe extern "C" fn(*mut c_void, *const c_void, usize) -> usize>,
    release: Option<unsafe extern "C" fn(*mut c_void)>,
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGDataConsumerCreate(info: *mut c_void, callbacks: *const Callbacks) -> *const c_void;
}

#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    static kCGImageDestinationLossyCompressionQuality: CFStringRef;
    fn CGImageDestinationCreateWithDataConsumer(
        consumer: *const c_void,
        type_: CFStringRef,
        count: usize,
        options: CFDictionaryRef,
    ) -> *const c_void;
    fn CGImageDestinationAddImageFromSource(
        destination: *const c_void,
        source: *const c_void,
        index: usize,
        options: CFDictionaryRef,
    );
    fn CGImageDestinationAddImage(
        destination: *mut c_void,
        image: *mut c_void,
        properties: *const c_void,
    );
    fn CGImageDestinationFinalize(destination: *mut c_void) -> bool;
}

struct Sink<'a> {
    bytes: Mutex<Vec<u8>>,
    limit_exceeded: AtomicBool,
    was_cancelled: AtomicBool,
    failed: AtomicBool,
    limit: usize,
    cancelled: &'a (dyn Fn() -> bool + Sync),
}

pub(in crate::studio::raster) fn png_checked(
    source: &Source<'_>,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<Vec<u8>, RasterError> {
    let index = source.primary_index();
    write_with_consumer("public.png", MAX_FILE_BYTES, cancelled, |destination| {
        // SAFETY: `destination` and `source` are live ImageIO objects for this synchronous call.
        unsafe {
            CGImageDestinationAddImageFromSource(destination, source.as_ptr(), index, ptr::null());
        }
    })
}

pub(in crate::studio::raster) fn cgimage(
    image: *const c_void,
    uti: &str,
    quality: Option<f64>,
    limit: usize,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<Vec<u8>, RasterError> {
    let options = quality.map(|value| {
        // SAFETY: `kCGImageDestinationLossyCompressionQuality` is an immortal ImageIO constant.
        let key =
            unsafe { CFString::wrap_under_get_rule(kCGImageDestinationLossyCompressionQuality) };
        let number = CFNumber::from(value);
        CFDictionary::<CFString, CFType>::from_CFType_pairs(&[(key, number.as_CFType())])
    });
    write_with_consumer(uti, limit, cancelled, |destination| {
        let dict = options
            .as_ref()
            .map_or(ptr::null(), |d| d.as_concrete_TypeRef().cast());
        // SAFETY: CoreGraphics/ImageIO declare `CGImageDestinationRef` and `CGImageRef` as mutable
        // opaque pointers in C typedefs; `AddImage` only reads `image` and mutates `destination`.
        unsafe {
            CGImageDestinationAddImage(destination.cast_mut(), image.cast_mut(), dict);
        }
    })
}

fn write_with_consumer(
    uti: &str,
    limit: usize,
    cancelled: &(dyn Fn() -> bool + Sync),
    add: impl FnOnce(*const c_void),
) -> Result<Vec<u8>, RasterError> {
    if cancelled() {
        return Err(RasterError::Cancelled);
    }
    let mut sink = Sink {
        bytes: Mutex::new(Vec::new()),
        limit_exceeded: AtomicBool::new(false),
        was_cancelled: AtomicBool::new(false),
        failed: AtomicBool::new(false),
        limit,
        cancelled,
    };
    let callbacks = Callbacks {
        put_bytes: Some(put_bytes),
        release: None,
    };
    // SAFETY: `sink` lives on this stack frame and outlives both `destination` and `consumer`.
    let consumer = Owned::new(unsafe {
        CGDataConsumerCreate((&mut sink as *mut Sink<'_>).cast(), &callbacks)
    })
    .map_err(|_| RasterError::UnreadableFile)?;
    let format = CFString::new(uti);
    // SAFETY: `consumer` and `format` are live CoreFoundation objects.
    let destination = Owned::new(unsafe {
        CGImageDestinationCreateWithDataConsumer(
            consumer.as_ptr(),
            format.as_concrete_TypeRef(),
            1,
            ptr::null(),
        )
    })
    .map_err(|_| RasterError::UnreadableFile)?;
    add(destination.as_ptr());
    // SAFETY: `destination` is a live `CGImageDestinationRef`; `Finalize` invokes `put_bytes` synchronously.
    let completed = unsafe { CGImageDestinationFinalize(destination.as_ptr().cast_mut()) };
    drop(destination);
    drop(consumer);
    if sink.was_cancelled.load(Ordering::Acquire) {
        return Err(RasterError::Cancelled);
    }
    if sink.limit_exceeded.load(Ordering::Acquire) {
        return Err(RasterError::ConvertedTooLarge);
    }
    if sink.failed.load(Ordering::Acquire) || !completed {
        return Err(RasterError::UnreadableFile);
    }
    let bytes = sink
        .bytes
        .into_inner()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    super::inspect(&bytes).map_err(|_| RasterError::UnreadableFile)?;
    Ok(bytes)
}

unsafe extern "C" fn put_bytes(info: *mut c_void, buffer: *const c_void, count: usize) -> usize {
    if info.is_null() || buffer.is_null() || count == 0 {
        return 0;
    }
    // SAFETY: `info` points to the stack-pinned `Sink` created in `write_with_consumer`.
    let sink = unsafe { &*info.cast::<Sink<'_>>() };
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        if sink.was_cancelled.load(Ordering::Acquire)
            || sink.limit_exceeded.load(Ordering::Acquire)
            || sink.failed.load(Ordering::Acquire)
        {
            return 0;
        }
        if (sink.cancelled)() {
            sink.was_cancelled.store(true, Ordering::Release);
            return 0;
        }
        let mut bytes = sink
            .bytes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if count > sink.limit.saturating_sub(bytes.len()) || bytes.try_reserve(count).is_err() {
            sink.limit_exceeded.store(true, Ordering::Release);
            return 0;
        }
        // SAFETY: ImageIO supplies `count` valid bytes in `buffer` for this synchronous callback.
        bytes.extend_from_slice(unsafe { std::slice::from_raw_parts(buffer.cast::<u8>(), count) });
        count
    }));
    match outcome {
        Ok(written) => written,
        Err(_) => {
            sink.failed.store(true, Ordering::Release);
            0
        }
    }
}
