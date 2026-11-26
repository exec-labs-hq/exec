use super::*;

#[test]
fn private_token_file_is_owner_only() {
    let path = std::env::temp_dir().join(format!("exec-qa-test-{}", uuid::Uuid::new_v4()));
    write_private(&path, b"test").unwrap();
    let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
    fs::remove_file(&path).unwrap();
    assert_eq!(mode, 0o600);
}

#[test]
fn drag_requires_a_finite_end_point() {
    assert!(native::drag_input(0.0, 0.0, Some(1.0), Some(2.0)).is_ok());
    assert!(native::drag_input(0.0, 0.0, None, Some(2.0)).is_err());
    assert!(native::drag_input(0.0, 0.0, Some(1.0), None).is_err());
    assert!(native::drag_input(0.0, 0.0, Some(f64::NAN), Some(2.0)).is_err());
    assert!(native::drag_input(0.0, 0.0, Some(1.0), Some(f64::INFINITY)).is_err());
}
