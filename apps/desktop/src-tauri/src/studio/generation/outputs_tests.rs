use base64::{engine::general_purpose::STANDARD, Engine};

use super::outputs::*;

fn response(images: &[(&str, String)], cost: Option<&str>) -> Response {
    Response {
        images: images
            .iter()
            .map(|(media_type, b64)| Image {
                media_type: (*media_type).into(),
                b64: b64.clone(),
                raw: None,
            })
            .collect(),
        cost_usd: cost.map(str::to_owned),
        status: None,
        requested: None,
        failure_code: None,
    }
}

fn png() -> Vec<u8> {
    include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/icons/icon.png")).to_vec()
}

#[test]
fn reported_cost_keeps_zero_and_omits_unknown_or_malformed_values() {
    assert_eq!(
        reported_cost(&response(&[], Some("0"))).as_deref(),
        Some("0")
    );
    assert_eq!(
        reported_cost(&response(&[], Some("0.00"))).as_deref(),
        Some("0.00")
    );
    assert_eq!(
        reported_cost(&response(&[], Some("0.27"))).as_deref(),
        Some("0.27")
    );
    for unknown in [
        None,
        Some(""),
        Some("-1"),
        Some("1e3"),
        Some("."),
        Some("1."),
        Some(".5"),
    ] {
        assert_eq!(reported_cost(&response(&[], unknown)), None);
    }
}

#[test]
fn a_wrong_image_count_is_refused_before_any_decode() {
    let encoded = STANDARD.encode(png());
    let one = response(&[("image/png", encoded.clone())], None);
    assert!(decode_all(one, 2).is_err());
    let two = response(
        &[("image/png", encoded.clone()), ("image/png", encoded)],
        None,
    );
    assert!(decode_all(two, 1).is_err());
    assert!(decode_all(response(&[], None), 1).is_err());
}

#[cfg(target_os = "macos")]
#[test]
fn an_explicit_partial_result_retains_valid_paid_images() {
    let response: Response = serde_json::from_value(serde_json::json!({
        "images": [{"media_type": "image/png", "b64": STANDARD.encode(png())}],
        "status": "partial", "requested": 2, "failure_code": "quota_exceeded"
    }))
    .unwrap();
    assert_eq!(decode_all(response, 2).unwrap().len(), 1);
}

#[test]
fn partial_metadata_cannot_turn_an_inconsistent_batch_into_success() {
    let image = serde_json::json!({"media_type": "image/png", "b64": STANDARD.encode(png())});
    for value in [
        serde_json::json!({"images": [], "status": "partial", "requested": 2, "failure_code": "timeout"}),
        serde_json::json!({"images": [image], "status": "partial", "requested": 3, "failure_code": "timeout"}),
        serde_json::json!({"images": [image], "status": "partial", "requested": 2}),
        serde_json::json!({"images": [image.clone(), image.clone()], "status": "partial", "requested": 2, "failure_code": "timeout"}),
        serde_json::json!({"images": [image.clone(), image.clone()], "status": "complete", "requested": 2, "failure_code": "timeout"}),
    ] {
        let response: Response = serde_json::from_value(value).unwrap();
        assert!(decode_all(response, 2).is_err());
    }
    assert!(serde_json::from_value::<Response>(serde_json::json!({"status": "maybe"})).is_err());
}

#[test]
fn malformed_base64_and_oversized_encoded_text_are_refused() {
    let bad = response(&[("image/png", "!!!not base64".into())], None);
    assert!(decode_all(bad, 1).is_err());
    let huge = "A".repeat(MAX_OUTPUT_BYTES.div_ceil(3) * 4 + 4);
    let result = decode_all(response(&[("image/png", huge)], None), 1);
    assert_eq!(result.err().unwrap().code, "too_large");
}

#[test]
fn non_raster_bytes_and_a_mismatched_declared_type_are_refused() {
    let text = STANDARD.encode(b"<svg></svg>");
    assert!(decode_all(response(&[("image/png", text)], None), 1).is_err());
    let png_as_jpeg = STANDARD.encode(png());
    assert!(decode_all(response(&[("image/jpeg", png_as_jpeg)], None), 1).is_err());
    let svg = STANDARD.encode(png());
    assert!(decode_all(response(&[("image/svg+xml", svg)], None), 1).is_err());
}

#[cfg(target_os = "macos")]
#[test]
fn a_matching_png_decodes_with_its_exact_bytes_and_mime() {
    let encoded = STANDARD.encode(png());
    let outputs = decode_all(
        response(
            &[("image/png", encoded.clone()), ("image/png", encoded)],
            None,
        ),
        2,
    )
    .unwrap();
    assert_eq!(outputs.len(), 2);
    assert_eq!(outputs[0].bytes, png());
    assert_eq!(outputs[1].mime, "image/png");
}
