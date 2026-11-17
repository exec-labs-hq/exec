use super::*;
use serde_json::json;

#[test]
fn structured_import_failures_preserve_the_wire_shape_and_hide_private_paths() {
    let error = RasterError::FileTooLarge { bytes: 200_000_000 };
    let issue = ImportIssue::from_raster(&error, Some(Path::new("/fixture/private/photo.png")));
    let failure = batch_failure(error, &[issue]);
    let (error, details): (ServiceError, Option<Value>) = failure.into();
    assert_eq!(error.code, "file_too_large");
    assert_eq!(
        details,
        Some(json!({
            "code": "file_too_large", "fileName": "photo.png", "bytes": 200_000_000
        }))
    );
    assert!(!serde_json::to_string(&details)
        .unwrap()
        .contains("/fixture/private"));
}

#[test]
fn batch_limits_preserve_structured_counts_and_unstructured_errors_stay_absent() {
    let (error, details): (ServiceError, Option<Value>) = ImportIssue::too_many_files(65).into();
    assert_eq!(error.code, "too_many_files");
    assert_eq!(
        details,
        Some(json!({"code": "too_many_files", "failedCount": 65}))
    );
    let expected = ServiceError::new("unavailable", "Image is unavailable.", true);
    let (error, details): (ServiceError, Option<Value>) =
        ImportFailure::from(expected.clone()).into();
    assert_eq!(error, expected);
    assert!(details.is_none());
}
