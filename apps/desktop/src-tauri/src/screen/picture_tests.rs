use super::*;

const DISPLAY: DisplayRect = DisplayRect {
    x: 100.0,
    y: 0.0,
    width: 2000.0,
    height: 1000.0,
};

fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
    Rect {
        x,
        y,
        width: w,
        height: h,
    }
}

#[test]
fn the_long_edge_is_bounded_and_the_shape_kept() {
    assert_eq!(fit(5120, 2880), Some((1280, 720)));
    assert_eq!(fit(2880, 5120), Some((720, 1280)));
    assert_eq!(fit(800, 600), Some((800, 600)), "never enlarged");
    assert_eq!(fit(0, 600), None);
}

#[test]
fn a_field_becomes_pixels_with_a_margin_on_a_shifted_display() {
    // 2000 pt -> 1000 px: half scale. Field at display x 200..400, y 300..340.
    let masks = mask_pixels(&[rect(300.0, 300.0, 200.0, 40.0)], DISPLAY, 1000, 500).unwrap();
    assert_eq!(
        masks,
        vec![PixelRect {
            x: 97,
            y: 147,
            width: 106,
            height: 26
        }]
    );
}

#[test]
fn masks_are_clipped_and_off_display_fields_need_none() {
    let masks = mask_pixels(&[rect(90.0, -10.0, 50.0, 30.0)], DISPLAY, 1000, 500).unwrap();
    assert_eq!((masks[0].x, masks[0].y), (0, 0));
    let none = mask_pixels(&[rect(5000.0, 0.0, 50.0, 30.0)], DISPLAY, 1000, 500).unwrap();
    assert!(none.is_empty());
}

#[test]
fn an_unusable_field_rectangle_refuses_the_picture() {
    for bad in [
        rect(f64::NAN, 0.0, 10.0, 10.0),
        rect(0.0, 0.0, 0.0, 10.0),
        rect(0.0, 0.0, 10.0, -1.0),
        rect(0.0, f64::INFINITY, 10.0, 10.0),
    ] {
        assert!(mask_pixels(&[bad], DISPLAY, 1000, 500).is_err());
    }
}

#[test]
fn a_display_with_a_nonfinite_or_empty_geometry_refuses_the_picture() {
    let field = [rect(10.0, 10.0, 20.0, 20.0)];
    for bad in [
        DisplayRect {
            x: f64::NAN,
            ..DISPLAY
        },
        DisplayRect {
            y: f64::INFINITY,
            ..DISPLAY
        },
        DisplayRect {
            width: f64::NAN,
            ..DISPLAY
        },
        DisplayRect {
            height: f64::INFINITY,
            ..DISPLAY
        },
        DisplayRect {
            width: 0.0,
            ..DISPLAY
        },
    ] {
        assert!(mask_pixels(&field, bad, 1000, 500).is_err(), "{bad:?}");
    }
}

#[test]
fn absurd_capture_sizes_cannot_overflow_the_fit() {
    let huge = usize::MAX / 2;
    let (w, h) = fit(huge, huge / 2).expect("bounded");
    assert_eq!((w, h), (1280, 640));
    assert!(fit(usize::MAX, 1).is_some_and(|(w, h)| w == 1280 && h >= 1));
}

#[test]
fn debug_output_never_contains_the_picture() {
    let image = RenderedImage {
        mime_type: "image/jpeg".into(),
        data: "SECRETPIXELS".into(),
        width: 1,
        height: 1,
    };
    assert!(!format!("{image:?}").contains("SECRETPIXELS"));
}

#[test]
fn a_larger_edge_keeps_the_shape_and_never_enlarges() {
    assert_eq!(fit_within(5120, 2880, 1600), Some((1600, 900)));
    assert_eq!(fit_within(1500, 900, 1600), Some((1500, 900)));
    assert_eq!(fit_within(0, 900, 1600), None);
}
