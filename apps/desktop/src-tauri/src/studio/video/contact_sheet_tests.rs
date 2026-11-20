//! Fail-before-fix unit tests for `studio::video::contact_sheet`.

use std::ffi::c_void;
use std::ptr;

use core_foundation::base::{CFRelease, TCFType};
use core_foundation::data::{CFData, CFDataRef};
use core_foundation::dictionary::CFDictionaryRef;
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::geometry::{CGPoint, CGRect, CGSize};

use super::contact_sheet::{
    build_contact_sheet, build_contact_sheet_from_paths, ContactSheetError, LabeledFrame,
    MAX_CONTACT_SHEET_JPEG_BYTES,
};

type CGImageRef = *mut c_void;
type CGContextRef = *mut c_void;
type CGColorSpaceRef = *mut c_void;
type CGImageSourceRef = *const c_void;
type CGImageDestinationRef = *mut c_void;
type CFMutableDataRef = *mut c_void;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFDataCreateMutable(allocator: *const c_void, capacity: isize) -> CFMutableDataRef;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGColorSpaceCreateDeviceRGB() -> CGColorSpaceRef;
    fn CGColorSpaceRelease(space: CGColorSpaceRef);
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: CGColorSpaceRef,
        bitmap_info: u32,
    ) -> CGContextRef;
    fn CGBitmapContextCreateImage(context: CGContextRef) -> CGImageRef;
    fn CGContextDrawImage(context: CGContextRef, rect: CGRect, image: CGImageRef);
    fn CGContextRelease(context: CGContextRef);
    fn CGImageGetWidth(image: CGImageRef) -> usize;
    fn CGImageGetHeight(image: CGImageRef) -> usize;
    fn CGImageRelease(image: CGImageRef);
}

#[link(name = "ImageIO", kind = "framework")]
extern "C" {
    fn CGImageSourceCreateWithData(data: CFDataRef, options: CFDictionaryRef) -> CGImageSourceRef;
    fn CGImageSourceCreateImageAtIndex(
        isrc: CGImageSourceRef,
        index: usize,
        options: CFDictionaryRef,
    ) -> CGImageRef;
    fn CGImageDestinationCreateWithData(
        data: CFMutableDataRef,
        type_: CFStringRef,
        count: usize,
        options: *const c_void,
    ) -> CGImageDestinationRef;
    fn CGImageDestinationAddImage(
        idst: CGImageDestinationRef,
        image: CGImageRef,
        properties: *const c_void,
    );
    fn CGImageDestinationFinalize(idst: CGImageDestinationRef) -> bool;
}

const K_CG_IMAGE_ALPHA_PREMULTIPLIED_LAST: u32 = 1;

fn make_png(width: usize, height: usize, mut fill: impl FnMut(usize, usize) -> [u8; 4]) -> Vec<u8> {
    let mut rgba = vec![0u8; width * height * 4];
    for y in 0..height {
        for x in 0..width {
            let px = fill(x, y);
            let idx = (y * width + x) * 4;
            rgba[idx..idx + 4].copy_from_slice(&px);
        }
    }
    unsafe {
        let space = CGColorSpaceCreateDeviceRGB();
        let ctx = CGBitmapContextCreate(
            rgba.as_mut_ptr().cast(),
            width,
            height,
            8,
            width * 4,
            space,
            K_CG_IMAGE_ALPHA_PREMULTIPLIED_LAST,
        );
        CGColorSpaceRelease(space);
        assert!(!ctx.is_null());
        let img = CGBitmapContextCreateImage(ctx);
        CGContextRelease(ctx);
        assert!(!img.is_null());

        let buf = CFDataCreateMutable(ptr::null(), 0);
        let uti = CFString::new("public.png");
        let dest = CGImageDestinationCreateWithData(buf, uti.as_concrete_TypeRef(), 1, ptr::null());
        assert!(!dest.is_null());
        CGImageDestinationAddImage(dest, img, ptr::null());
        assert!(CGImageDestinationFinalize(dest));
        CFRelease(dest);
        CGImageRelease(img);
        CFData::wrap_under_create_rule(buf.cast()).to_vec()
    }
}

fn decode_jpeg_rgba(bytes: &[u8]) -> (usize, usize, Vec<u8>) {
    assert!(bytes.starts_with(&[0xFF, 0xD8]), "missing JPEG SOI");
    assert!(bytes.ends_with(&[0xFF, 0xD9]), "missing JPEG EOI");
    unsafe {
        let cf = CFData::from_buffer(bytes);
        let src = CGImageSourceCreateWithData(cf.as_concrete_TypeRef(), ptr::null());
        assert!(!src.is_null());
        let img = CGImageSourceCreateImageAtIndex(src, 0, ptr::null());
        CFRelease(src);
        assert!(!img.is_null(), "JPEG failed to decode");
        let (w, h) = (CGImageGetWidth(img), CGImageGetHeight(img));
        let mut rgba = vec![0u8; w * h * 4];
        let space = CGColorSpaceCreateDeviceRGB();
        let ctx = CGBitmapContextCreate(
            rgba.as_mut_ptr().cast(),
            w,
            h,
            8,
            w * 4,
            space,
            K_CG_IMAGE_ALPHA_PREMULTIPLIED_LAST,
        );
        CGColorSpaceRelease(space);
        CGContextDrawImage(
            ctx,
            CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(w as f64, h as f64)),
            img,
        );
        CGContextRelease(ctx);
        CGImageRelease(img);
        (w, h, rgba)
    }
}

#[test]
fn stitches_1_to_6_png_frames_with_visible_timestamp_labels_and_rejects_invalid_inputs() {
    assert_eq!(
        build_contact_sheet(&[], MAX_CONTACT_SHEET_JPEG_BYTES),
        Err(ContactSheetError::EmptyOrTooManyFrames(0))
    );
    let one_png = make_png(320, 180, |_, _| [20, 90, 210, 255]);
    let seven: Vec<_> = (0..7)
        .map(|i| LabeledFrame {
            png_bytes: one_png.clone(),
            label: format!("{i}.0s"),
        })
        .collect();
    assert_eq!(
        build_contact_sheet(&seven, MAX_CONTACT_SHEET_JPEG_BYTES),
        Err(ContactSheetError::EmptyOrTooManyFrames(7))
    );
    assert!(matches!(
        build_contact_sheet(
            &[LabeledFrame {
                png_bytes: b"not-a-png".to_vec(),
                label: "0.0s".into(),
            }],
            MAX_CONTACT_SHEET_JPEG_BYTES
        ),
        Err(ContactSheetError::InvalidPng(_))
    ));

    for (count, expected_grid) in [(1, (1, 1)), (2, (2, 1)), (4, (2, 2)), (6, (3, 2))] {
        let frames: Vec<_> = (0..count)
            .map(|i| LabeledFrame {
                png_bytes: one_png.clone(),
                label: format!("{:.2}s ({}%)", i as f64 * 0.5, i * 20),
            })
            .collect();
        let sheet = build_contact_sheet(&frames, MAX_CONTACT_SHEET_JPEG_BYTES)
            .expect("contact sheet builds");
        assert_eq!((sheet.columns, sheet.rows), expected_grid);
        assert!(sheet.jpeg_bytes.len() <= MAX_CONTACT_SHEET_JPEG_BYTES);
        assert!(sheet.jpeg_bytes.len() * 4 / 3 <= 640 * 1024);
        let (dw, dh, _) = decode_jpeg_rgba(&sheet.jpeg_bytes);
        assert_eq!((dw as u32, dh as u32), (sheet.width, sheet.height));
    }

    // Verify timestamp labels visibly stamp crisp bright pixels and differ when label text changes
    let sheet_a = build_contact_sheet(
        &[LabeledFrame {
            png_bytes: one_png.clone(),
            label: "0.00s (0%)".into(),
        }],
        MAX_CONTACT_SHEET_JPEG_BYTES,
    )
    .unwrap();
    let sheet_b = build_contact_sheet(
        &[LabeledFrame {
            png_bytes: one_png.clone(),
            label: "2.97s (99%)".into(),
        }],
        MAX_CONTACT_SHEET_JPEG_BYTES,
    )
    .unwrap();
    let (_, _, px_a) = decode_jpeg_rgba(&sheet_a.jpeg_bytes);
    let (_, _, px_b) = decode_jpeg_rgba(&sheet_b.jpeg_bytes);
    assert_ne!(px_a, px_b, "different labels must alter rendered pixels");
    let bright_glyph_pixels = px_a
        .as_chunks::<4>()
        .0
        .iter()
        .filter(|px| px[0] > 180 && px[1] > 180 && px[2] > 180)
        .count();
    assert!(
        bright_glyph_pixels >= 20,
        "expected visible white label glyphs, got {bright_glyph_pixels}"
    );

    // Path-based entrypoint works too
    let dir = std::env::temp_dir().join(format!("exec-cs-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let p = dir.join("f0.png");
    std::fs::write(&p, &one_png).unwrap();
    let from_disk =
        build_contact_sheet_from_paths(&[(p, "0.0s".into())], MAX_CONTACT_SHEET_JPEG_BYTES)
            .expect("from paths");
    assert_eq!((from_disk.columns, from_disk.rows), (1, 1));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn enforces_strict_jpeg_byte_cap_by_lowering_quality_and_downscaling() {
    let noisy = make_png(960, 540, |x, y| {
        let mut s = ((x as u32).wrapping_mul(747_796_405))
            .wrapping_add((y as u32).wrapping_mul(2_891_336_453));
        s ^= s >> 16;
        s = s.wrapping_mul(2_246_822_519);
        [
            (s & 0xFF) as u8,
            ((s >> 8) & 0xFF) as u8,
            ((s >> 16) & 0xFF) as u8,
            255,
        ]
    });
    let frames: Vec<_> = (0..6)
        .map(|i| LabeledFrame {
            png_bytes: noisy.clone(),
            label: format!("{i}.00s"),
        })
        .collect();
    let tight_budget = 32 * 1024;
    let sheet =
        build_contact_sheet(&frames, tight_budget).expect("fits under 32 KiB via downscale");
    assert!(
        sheet.jpeg_bytes.len() <= tight_budget,
        "expected <= {tight_budget}, got {}",
        sheet.jpeg_bytes.len()
    );
    let (w, h, _) = decode_jpeg_rgba(&sheet.jpeg_bytes);
    assert!(w > 0 && h > 0);
}
