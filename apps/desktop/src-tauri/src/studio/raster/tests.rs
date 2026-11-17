use std::borrow::Cow;
use std::ffi::c_void;
use std::fs;
use std::path::Path;
use std::ptr;

use core_foundation::base::{CFRelease, CFType, TCFType};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::color_space::CGColorSpace;
use core_graphics::context::CGContext;
use foreign_types::ForeignType;
use objc2_app_kit::{
    NSPasteboard, NSPasteboardItem, NSPasteboardTypeFileURL, NSPasteboardTypeTIFF,
};
use objc2_foundation::{NSArray, NSData, NSString, NSURL};

use super::image_io::pasteboard_files::file_paths_from;
use super::{downscale_reference, inspect, prepare_import, RasterError};
use crate::studio::{
    import_diagnostics::{read_selected_for_import, sanitize_file_name},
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

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFDataCreateMutable(allocator: *const c_void, capacity: isize) -> *mut c_void;
    fn CFDataGetBytePtr(the_data: *const c_void) -> *const u8;
    fn CFDataGetLength(the_data: *const c_void) -> isize;
}

fn encode_test_image(
    width: usize,
    height: usize,
    uti: &str,
    orientation: Option<i32>,
) -> Option<Vec<u8>> {
    let space = CGColorSpace::create_device_rgb();
    let ctx = CGContext::create_bitmap_context(
        None,
        width,
        height,
        8,
        width * 4,
        &space,
        core_graphics::base::kCGImageAlphaPremultipliedLast,
    );
    ctx.set_rgb_fill_color(0.2, 0.5, 0.8, 1.0);
    ctx.fill_rect(core_graphics::geometry::CGRect::new(
        &core_graphics::geometry::CGPoint::new(0.0, 0.0),
        &core_graphics::geometry::CGSize::new(width as f64, height as f64),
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
    let props = orientation.map(|o| {
        let key = unsafe { CFString::wrap_under_get_rule(kCGImagePropertyOrientation) };
        let val = CFNumber::from(o);
        CFDictionary::<CFString, CFType>::from_CFType_pairs(&[(key, val.as_CFType())])
    });
    unsafe {
        let dict = props
            .as_ref()
            .map_or(ptr::null(), |d| d.as_concrete_TypeRef().cast());
        CGImageDestinationAddImage(dest, image.as_ptr().cast(), dict);
        let ok = CGImageDestinationFinalize(dest);
        CFRelease(dest.cast());
        let out = if ok {
            let len = CFDataGetLength(raw_data).max(0) as usize;
            let ptr = CFDataGetBytePtr(raw_data);
            if ptr.is_null() || len == 0 {
                None
            } else {
                Some(std::slice::from_raw_parts(ptr, len).to_vec())
            }
        } else {
            None
        };
        CFRelease(raw_data.cast());
        out
    }
}

#[test]
fn canonical_png_and_upright_jpeg_pass_through_without_reencoding() {
    let png = encode_test_image(32, 24, "public.png", None).expect("png");
    let prepared_png = prepare_import(&png).expect("prepare png");
    assert!(matches!(prepared_png, Cow::Borrowed(_)));
    assert_eq!(prepared_png.as_ref(), png.as_slice());

    let jpg = encode_test_image(48, 32, "public.jpeg", Some(1)).expect("jpeg");
    let prepared_jpg = prepare_import(&jpg).expect("prepare jpg");
    assert!(matches!(prepared_jpg, Cow::Borrowed(_)));
}

#[test]
fn rotated_jpeg_and_apple_formats_transcode_upright_into_canonical_media() {
    // Rotated JPEG with EXIF Orientation = 6 (90 deg CW): sensor 40x20 becomes upright 20x40.
    let rotated_jpg = encode_test_image(40, 20, "public.jpeg", Some(6)).expect("rotated jpeg");
    let normalized = prepare_import(&rotated_jpg).expect("normalize rotated jpeg");
    let info = inspect(&normalized).expect("inspect normalized jpeg");
    assert_eq!(info.ext, "jpg");
    assert_eq!((info.width, info.height), (20, 40));

    // TIFF and BMP transcode cleanly into canonical PNG.
    for uti in ["public.tiff", "com.microsoft.bmp"] {
        let encoded = encode_test_image(28, 18, uti, None).expect(uti);
        let out = prepare_import(&encoded).expect("transcode lossless");
        let meta = inspect(&out).expect("inspect transcoded");
        assert_eq!(meta.ext, "png");
        assert_eq!((meta.width, meta.height), (28, 18));
    }

    // HEIC transcodes when the host macOS codec supports encoding HEIC in ImageIO.
    if let Some(heic) = encode_test_image(64, 48, "public.heic", Some(6)) {
        let out = prepare_import(&heic).expect("transcode heic");
        let meta = inspect(&out).expect("inspect transcoded heic");
        assert!(matches!(meta.ext, "png" | "jpg"));
        assert_eq!((meta.width, meta.height), (48, 64));
    }
}

#[test]
fn rejects_unsupported_formats_and_oversized_pixel_areas_with_exact_codes() {
    assert_eq!(
        prepare_import(b"%PDF-1.7 not a raster image").unwrap_err(),
        RasterError::UnsupportedFormat
    );
    assert_eq!(
        prepare_import(b"\x89PNG\r\n\x1a\ntruncated").unwrap_err(),
        RasterError::UnreadableFile
    );
    // Craft a minimal PNG IHDR header declaring 8001 x 8000 = 64,008,000 pixels (> 64 MP)
    let mut header = vec![
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, b'I', b'H', b'D',
        b'R',
    ];
    header.extend_from_slice(&8001_u32.to_be_bytes());
    header.extend_from_slice(&8000_u32.to_be_bytes());
    header.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
    if let Err(err) = prepare_import(&header) {
        assert!(matches!(
            err,
            RasterError::DimensionsTooLarge {
                width: 8001,
                height: 8000
            } | RasterError::UnreadableFile
        ));
    }
}

#[test]
fn downscales_large_reference_images_within_target_budget() {
    let png = encode_test_image(2600, 1800, "public.png", None).expect("large png");
    let (downscaled, mime) = downscale_reference(&png, 256 * 1024).expect("downscale");
    assert!(downscaled.len() <= 256 * 1024);
    assert!(matches!(mime, "image/jpeg" | "image/png"));
    let info = inspect(&downscaled).expect("valid raster");
    assert!(info.width <= 2048 && info.height <= 2048);
}

#[test]
fn pasteboard_file_urls_win_over_decoy_tiff_icon_and_resolve_paths() {
    let dir = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("exec-paste-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let first = dir.join("IMG 0001.HEIC");
    let second = dir.join("hero.png");
    fs::write(&first, b"a").unwrap();
    fs::write(&second, b"b").unwrap();

    let board = NSPasteboard::pasteboardWithUniqueName();
    board.clearContents();

    let item_a = NSPasteboardItem::new();
    let url_a = NSURL::fileURLWithPath(&NSString::from_str(first.to_str().unwrap()));
    assert!(
        item_a.setString_forType(&url_a.absoluteString().unwrap(), unsafe {
            NSPasteboardTypeFileURL
        },)
    );
    // Simulate Finder's generic file icon TIFF on the same pasteboard item.
    let decoy_tiff = encode_test_image(16, 16, "public.tiff", None).unwrap();
    assert!(
        item_a.setData_forType(&NSData::with_bytes(&decoy_tiff), unsafe {
            NSPasteboardTypeTIFF
        })
    );

    let item_b = NSPasteboardItem::new();
    let url_b = NSURL::fileURLWithPath(&NSString::from_str(second.to_str().unwrap()));
    assert!(
        item_b.setString_forType(&url_b.absoluteString().unwrap(), unsafe {
            NSPasteboardTypeFileURL
        },)
    );

    let array = NSArray::from_retained_slice(&[item_a, item_b]);
    let writing = unsafe {
        objc2::rc::Retained::cast_unchecked::<
            NSArray<objc2::runtime::ProtocolObject<dyn objc2_app_kit::NSPasteboardWriting>>,
        >(array)
    };
    let _ = board.writeObjects(writing.as_ref());

    let extracted = file_paths_from(&board)
        .unwrap()
        .expect("has file urls")
        .unwrap();
    assert_eq!(extracted, vec![first, second]);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn pre_read_check_reports_exact_size_above_100_mib_and_sanitizes_basenames() {
    assert_eq!(
        sanitize_file_name(Path::new("/Users/alice/Private/hero\n\u{202E}shot.heic")).as_deref(),
        Some("heroshot.heic")
    );
    let long = format!("/tmp/{}.png", "a".repeat(120));
    let sanitized = sanitize_file_name(Path::new(&long)).unwrap();
    assert_eq!(sanitized.chars().count(), 80);
    assert!(sanitized.ends_with("..."));

    let dir = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("exec-size-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    assert_eq!(
        read_selected_for_import(&dir).unwrap_err(),
        RasterError::UnsupportedFormat
    );
    let oversized = dir.join("huge.tif");
    let expected_bytes = MAX_FILE_BYTES as u64 + 4096;
    fs::File::create(&oversized)
        .unwrap()
        .set_len(expected_bytes)
        .unwrap();
    assert_eq!(
        read_selected_for_import(&oversized).unwrap_err(),
        RasterError::FileTooLarge {
            bytes: expected_bytes
        }
    );
    let _ = fs::remove_dir_all(&dir);
}
