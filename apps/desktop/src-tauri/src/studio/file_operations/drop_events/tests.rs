use super::*;

#[test]
fn only_bounded_absolute_native_metadata_is_admitted() {
    let paths = vec![PathBuf::from("/tmp/native-image.png")];
    assert!(valid_metadata(&paths, 24.0, 48.0));
    for (paths, x, y) in [
        (Vec::new(), 0.0, 0.0),
        (vec![PathBuf::from("relative.png")], 0.0, 0.0),
        (
            vec![PathBuf::from(format!("/{}", "x".repeat(4096)))],
            0.0,
            0.0,
        ),
        (vec![PathBuf::from("/tmp/file"); 65], 0.0, 0.0),
        (paths.clone(), f64::NAN, 0.0),
        (paths, f64::INFINITY, 0.0),
    ] {
        assert!(!valid_metadata(&paths, x, y));
    }
}

#[test]
fn physical_positions_convert_once_to_css_window_pixels() {
    assert_eq!(css_coordinates((120.0, 240.0), 2.0), Some((60.0, 120.0)));
    assert_eq!(css_coordinates((-20.0, 10.0), 1.25), Some((-16.0, 8.0)));
    for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(css_coordinates((120.0, 240.0), scale), None);
    }
    assert_eq!(css_coordinates((f64::MAX, 1.0), f64::MIN_POSITIVE), None);
}
