//! ImageIO output callback refuses growth beyond the admitted raster byte limit.
use std::ffi::c_void;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use core_foundation::base::TCFType;
use core_foundation::dictionary::CFDictionaryRef;
use core_foundation::string::{CFString, CFStringRef};
use exec_domain::reliability::ServiceError;

use super::{Owned, Source};
use crate::studio::{host::errors, media_registry::MAX_FILE_BYTES};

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
    fn CGImageDestinationFinalize(destination: *mut c_void) -> bool;
}

struct Sink {
    bytes: Mutex<Vec<u8>>,
    failed: AtomicBool,
}

pub(super) fn png(source: &Source) -> Result<Vec<u8>, ServiceError> {
    let mut sink = Sink {
        bytes: Mutex::new(Vec::new()),
        failed: AtomicBool::new(false),
    };
    let callbacks = Callbacks {
        put_bytes: Some(put_bytes),
        release: None,
    };
    let consumer =
        Owned::new(unsafe { CGDataConsumerCreate((&mut sink as *mut Sink).cast(), &callbacks) })?;
    let format = CFString::new("public.png");
    let destination = Owned::new(unsafe {
        CGImageDestinationCreateWithDataConsumer(
            consumer.0,
            format.as_concrete_TypeRef(),
            1,
            ptr::null(),
        )
    })?;
    unsafe {
        CGImageDestinationAddImageFromSource(destination.0, source.raw.0, 0, ptr::null());
    }
    let completed = unsafe { CGImageDestinationFinalize(destination.0.cast_mut()) };
    // The stack-owned sink outlives both C owners; no callback can access it afterwards.
    drop(destination);
    drop(consumer);
    if sink.failed.load(Ordering::Acquire) {
        return Err(errors::too_large());
    }
    if !completed {
        return Err(errors::invalid());
    }
    let bytes = sink.bytes.into_inner().map_err(|_| errors::unavailable())?;
    super::inspect(&bytes)?;
    Ok(bytes)
}

unsafe extern "C" fn put_bytes(info: *mut c_void, buffer: *const c_void, count: usize) -> usize {
    if info.is_null() || buffer.is_null() || count == 0 {
        return 0;
    }
    let sink = unsafe { &*info.cast::<Sink>() };
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        if sink.failed.load(Ordering::Acquire) {
            return 0;
        }
        let Ok(mut bytes) = sink.bytes.lock() else {
            return 0;
        };
        if count > MAX_FILE_BYTES.saturating_sub(bytes.len()) || bytes.try_reserve(count).is_err() {
            sink.failed.store(true, Ordering::Release);
            return 0;
        }
        // ImageIO supplies count bytes from a live buffer for this synchronous callback.
        bytes.extend_from_slice(unsafe { std::slice::from_raw_parts(buffer.cast::<u8>(), count) });
        count
    }));
    match outcome {
        Ok(count) => count,
        Err(_) => {
            sink.failed.store(true, Ordering::Release);
            0
        }
    }
}
