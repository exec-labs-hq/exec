use std::ffi::c_void;
use std::fs;
use std::path::Path;
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};

use core_foundation::base::{CFRelease, CFType, TCFType};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::base::{kCGImageAlphaNone, kCGImageAlphaPremultipliedLast};
use core_graphics::color_space::CGColorSpace;
use core_graphics::context::CGContext;
use core_graphics::geometry::{CGPoint, CGRect, CGSize};
use foreign_types::ForeignType;

use super::image_io::{encode, Source};
use super::{
    has_supported_image_magic, inspect, prepare_import, prepare_import_cancellable, RasterError,
};
use crate::studio::{
    checked_file::CheckedFile,
    import_diagnostics::{read_selected_for_import, sanitize_file_name, ImportIssue},
    media_registry::MAX_FILE_BYTES,
};

#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    static kCGImagePropertyOrientation: CFStringRef;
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

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGColorSpaceCreateDeviceCMYK() -> *mut c_void;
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
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFDataCreateMutable(allocator: *const c_void, capacity: isize) -> *mut c_void;
    fn CFDataGetBytePtr(the_data: *const c_void) -> *const u8;
    fn CFDataGetLength(the_data: *const c_void) -> isize;
}

fn finish_destination(raw_data: *mut c_void, dest: *mut c_void) -> Option<Vec<u8>> {
    unsafe {
        let ok = CGImageDestinationFinalize(dest);
        CFRelease(dest.cast());
        let out = if ok {
            let len = CFDataGetLength(raw_data).max(0) as usize;
            let bytes = CFDataGetBytePtr(raw_data);
            (!bytes.is_null() && len > 0).then(|| std::slice::from_raw_parts(bytes, len).to_vec())
        } else {
            None
        };
        CFRelease(raw_data.cast());
        out
    }
}

fn rgb_context(width: usize, height: usize) -> CGContext {
    let space = CGColorSpace::create_device_rgb();
    CGContext::create_bitmap_context(
        None,
        width,
        height,
        8,
        width * 4,
        &space,
        kCGImageAlphaPremultipliedLast,
    )
}

fn encode_rgba_with_orientation(
    width: usize,
    height: usize,
    uti: &str,
    orientation: i32,
) -> Option<Vec<u8>> {
    let ctx = rgb_context(width, height);
    ctx.set_rgb_fill_color(0.1, 0.6, 0.4, 1.0);
    ctx.fill_rect(CGRect::new(
        &CGPoint::new(0.0, 0.0),
        &CGSize::new(width as f64, height as f64),
    ));
    let image = ctx.create_image()?;
    let raw_data = unsafe { CFDataCreateMutable(ptr::null(), 0) };
    if raw_data.is_null() {
        return None;
    }
    let format = CFString::new(uti);
    let dest = unsafe {
        CGImageDestinationCreateWithData(raw_data, format.as_concrete_TypeRef(), 1, ptr::null())
    };
    if dest.is_null() {
        unsafe { CFRelease(raw_data.cast()) };
        return None;
    }
    let key = unsafe { CFString::wrap_under_get_rule(kCGImagePropertyOrientation) };
    let props = CFDictionary::<CFString, CFType>::from_CFType_pairs(&[(
        key,
        CFNumber::from(orientation).as_CFType(),
    )]);
    unsafe {
        CGImageDestinationAddImage(
            dest,
            image.as_ptr().cast(),
            props.as_concrete_TypeRef().cast(),
        );
    }
    finish_destination(raw_data, dest)
}

fn encode_cmyk_jpeg(width: usize, height: usize) -> Option<Vec<u8>> {
    let mut cmyk_pixels = vec![64_u8; width * height * 4];
    unsafe {
        let space = CGColorSpaceCreateDeviceCMYK();
        if space.is_null() {
            return None;
        }
        let ctx = CGBitmapContextCreate(
            cmyk_pixels.as_mut_ptr().cast(),
            width,
            height,
            8,
            width * 4,
            space,
            kCGImageAlphaNone,
        );
        CFRelease(space.cast());
        if ctx.is_null() {
            return None;
        }
        let image = CGBitmapContextCreateImage(ctx);
        CFRelease(ctx.cast());
        if image.is_null() {
            return None;
        }
        let raw_data = CFDataCreateMutable(ptr::null(), 0);
        if raw_data.is_null() {
            CFRelease(image.cast());
            return None;
        }
        let format = CFString::new("public.jpeg");
        let dest = CGImageDestinationCreateWithData(
            raw_data,
            format.as_concrete_TypeRef(),
            1,
            ptr::null(),
        );
        if dest.is_null() {
            CFRelease(image.cast());
            CFRelease(raw_data.cast());
            return None;
        }
        CGImageDestinationAddImage(dest, image, ptr::null());
        CFRelease(image.cast());
        finish_destination(raw_data, dest)
    }
}

#[test]
fn magic_header_pre_gate_rejects_non_image_containers_and_admits_heif_avif_tiff_bmp() {
    for non_image in [
        &b"%PDF-1.7\n1 0 obj"[..],
        &b"PK\x03\x04ziparchive"[..],
        &b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"[..],
        &b"\x00\x00\x00\x14ftypqt  \x00\x00\x02\x00qt  "[..],
        &b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2"[..],
    ] {
        assert!(!has_supported_image_magic(non_image));
    }
    assert!(has_supported_image_magic(
        b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic"
    ));
    assert!(has_supported_image_magic(
        b"\x00\x00\x00\x1cftypisom\x00\x00\x00\x00isommiafavif"
    ));
    assert!(has_supported_image_magic(b"II*\0\x08\x00\x00\x00"));
    assert!(has_supported_image_magic(b"MM\0*\x00\x00\x00\x08"));
    assert!(has_supported_image_magic(&[
        b'B', b'M', 0, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0
    ]));

    let dir = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("exec-magic-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let disguised_pdf = dir.join("disguised.png");
    fs::write(&disguised_pdf, b"%PDF-1.7 fake image content").unwrap();
    assert_eq!(
        read_selected_for_import(&disguised_pdf).unwrap_err(),
        RasterError::UnsupportedFormat
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn icloud_stub_and_nfd_double_dot_filenames_surface_clean_diagnostics() {
    let stub = Path::new("/Users/alice/Desktop/.IMG_0042.HEIC.icloud");
    assert_eq!(
        read_selected_for_import(stub).unwrap_err(),
        RasterError::CloudFileNotDownloaded
    );
    let issue = ImportIssue::from_raster(&RasterError::CloudFileNotDownloaded, Some(stub));
    assert_eq!(issue.code, "cloud_not_downloaded");
    assert_eq!(issue.file_name.as_deref(), Some("IMG_0042.HEIC"));

    // NFD decomposed accents (macOS HFS+/APFS style) and `..` inside a basename stay intact.
    let nfd = Path::new("/Users/alice/Downloads/cafe\u{0301}..final.png");
    assert_eq!(
        sanitize_file_name(nfd).as_deref(),
        Some("cafe\u{0301}..final.png")
    );
}

#[test]
fn encode_distinguishes_converted_too_large_from_mid_stream_cancellation() {
    let png = encode_rgba_with_orientation(64, 64, "public.png", 1).expect("png");
    let source = Source::new(&png).expect("source");
    assert_eq!(
        encode::png_checked(&source, &|| true).unwrap_err(),
        RasterError::Cancelled
    );

    let image = rgb_context(128, 128).create_image().unwrap();
    // Tiny 32-byte destination ceiling triggers `ConvertedTooLarge` inside `put_bytes`.
    assert_eq!(
        encode::cgimage(image.as_ptr().cast(), "public.png", None, 32, &|| false).unwrap_err(),
        RasterError::ConvertedTooLarge
    );

    let abort = AtomicBool::new(true);
    assert_eq!(
        prepare_import_cancellable(&png, &|| abort.load(Ordering::Acquire)).unwrap_err(),
        RasterError::Cancelled
    );
}

#[test]
fn checked_file_refuses_toctou_truncation_or_replacement_between_open_and_read() {
    let dir = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("exec-toctou-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("mutated.png");
    let png = encode_rgba_with_orientation(24, 24, "public.png", 1).expect("png");
    fs::write(&path, &png).unwrap();

    let checked = CheckedFile::open(&dir, Path::new("mutated.png"), MAX_FILE_BYTES, None).unwrap();
    // Mutate file contents/length after `CheckedFile::open` captured `Stamp`.
    fs::write(&path, b"\x89PNG\r\n\x1a\ntruncated").unwrap();
    assert!(checked.read(MAX_FILE_BYTES).is_err());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn exif_rotated_png_and_cmyk_jpeg_normalize_to_upright_srgb_media() {
    let rotated_png = encode_rgba_with_orientation(40, 20, "public.png", 6).expect("rotated png");
    let upright_png = prepare_import(&rotated_png).expect("normalize rotated png");
    let png_info = inspect(&upright_png).expect("inspect upright png");
    assert_eq!(png_info.ext, "png");
    assert_eq!((png_info.width, png_info.height), (20, 40));

    let cmyk_jpg = encode_cmyk_jpeg(36, 24).expect("cmyk jpeg");
    assert!(Source::new(&cmyk_jpg).unwrap().is_cmyk());
    let srgb_jpg = prepare_import(&cmyk_jpg).expect("normalize cmyk jpeg to srgb");
    let out_source = Source::new(&srgb_jpg).expect("srgb source");
    assert!(!out_source.is_cmyk());
    let jpg_info = inspect(&srgb_jpg).expect("inspect srgb jpeg");
    assert_eq!(jpg_info.ext, "jpg");
    assert_eq!((jpg_info.width, jpg_info.height), (36, 24));
}
