use super::*;

fn white(width: usize, height: usize) -> Img {
    // SAFETY: plain CoreGraphics calls on objects created and checked here.
    unsafe {
        let space = CGColorSpaceCreateDeviceRGB();
        let context =
            CGBitmapContextCreate(ptr::null_mut(), width, height, 8, 0, space, OPAQUE_RGB);
        CGColorSpaceRelease(space);
        let context = Bitmap(context);
        CGContextSetRGBFillColor(context.0, 1.0, 1.0, 1.0, 1.0);
        CGContextFillRect(
            context.0,
            CGRect::new(
                &CGPoint::new(0.0, 0.0),
                &CGSize::new(width as f64, height as f64),
            ),
        );
        Img(CGBitmapContextCreateImage(context.0))
    }
}

/// The red byte at (x, y from the top).
fn red(context: &Bitmap, height: usize, x: usize, y: usize) -> u8 {
    assert!(y < height);
    // SAFETY: the bitmap owns `bytes_per_row * height` bytes and the index is inside them.
    unsafe {
        let stride = CGBitmapContextGetBytesPerRow(context.0);
        *CGBitmapContextGetData(context.0).add(y * stride + x * 4)
    }
}

#[test]
fn masked_pixels_are_black_before_any_encoding_and_the_rest_is_kept() {
    let mask = PixelRect {
        x: 10,
        y: 20,
        width: 30,
        height: 8,
    };
    let context = compose(&white(100, 50), 100, 50, &[mask]).unwrap();
    assert_eq!(red(&context, 50, 12, 22), 0, "inside the mask");
    assert_eq!(red(&context, 50, 39, 27), 0, "last masked pixel");
    assert_eq!(red(&context, 50, 40, 22), 255, "right of the mask");
    assert_eq!(red(&context, 50, 12, 28), 255, "below the mask");
    assert_eq!(red(&context, 50, 12, 19), 255, "above the mask");
}

#[test]
fn a_large_capture_is_scaled_to_the_bound_and_encodes_under_the_result_limit() {
    let context = compose(&white(4000, 1000), 1280, 320, &[]).unwrap();
    assert_eq!(red(&context, 320, 1279, 319), 255);
    // SAFETY: a live bitmap context.
    let image = Img(unsafe { CGBitmapContextCreateImage(context.0) });
    // SAFETY: a live image.
    assert_eq!(
        unsafe { (CGImageGetWidth(image.0), CGImageGetHeight(image.0)) },
        (1280, 320)
    );
    let data = base64::engine::general_purpose::STANDARD
        .encode(jpeg(&image, QUALITIES[0]).expect("encodes"));
    assert!(data.len() <= MAX_IMAGE_BYTES);
}

#[test]
fn a_field_is_painted_on_source_pixels_and_survives_the_downscale() {
    // 400x100 source, field at x 100..200: after halving it must cover x 50..100.
    let mask = PixelRect {
        x: 100,
        y: 0,
        width: 100,
        height: 100,
    };
    let painted = masked_scaled(&white(400, 100), (400, 100), (200, 50), &[mask]).unwrap();
    // SAFETY: a live image.
    assert_eq!(
        unsafe { (CGImageGetWidth(painted.0), CGImageGetHeight(painted.0)) },
        (200, 50)
    );
    let again = compose(&painted, 200, 50, &[]).unwrap();
    assert_eq!(red(&again, 50, 75, 25), 0, "inside the scaled field");
    assert_eq!(red(&again, 50, 20, 25), 255, "outside it");
}

#[test]
fn a_bright_high_contrast_field_leaves_no_unmasked_pixel_after_the_downscale() {
    // A white, striped 1000x400 source; the field (x 300..500, y 100..200) is pure white stripes.
    let source = white(1000, 400);
    // SAFETY: plain CoreGraphics calls on live objects created here.
    let striped = unsafe {
        let space = CGColorSpaceCreateDeviceRGB();
        let context = Bitmap(CGBitmapContextCreate(
            ptr::null_mut(),
            1000,
            400,
            8,
            0,
            space,
            OPAQUE_RGB,
        ));
        CGColorSpaceRelease(space);
        CGContextDrawImage(
            context.0,
            CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(1000.0, 400.0)),
            source.0,
        );
        CGContextSetRGBFillColor(context.0, 0.0, 0.0, 0.0, 1.0);
        for x in (0..1000).step_by(2) {
            CGContextFillRect(
                context.0,
                CGRect::new(&CGPoint::new(x as f64, 0.0), &CGSize::new(1.0, 400.0)),
            );
        }
        Img(CGBitmapContextCreateImage(context.0))
    };
    let mask = PixelRect {
        x: 300,
        y: 100,
        width: 200,
        height: 100,
    };
    let painted = masked_scaled(&striped, (1000, 400), (500, 200), &[mask]).unwrap();
    let out = compose(&painted, 500, 200, &[]).unwrap();
    // The field covers x 150..250, y 50..100 once halved. Edge pixels blend the black mask with
    // what lies OUTSIDE the field (the resampler's reach), never with what was inside, so every
    // pixel at least 2 in from the edge must be exactly black.
    for y in 52..98 {
        for x in 152..248 {
            assert_eq!(red(&out, 200, x, y), 0, "unmasked pixel at {x},{y}");
        }
    }
}
