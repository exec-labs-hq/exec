use super::outputs::{decode_all, Image, Response};
use super::outputs_binary::parse_reply;
use base64::{engine::general_purpose::STANDARD, Engine};

fn png() -> Vec<u8> {
    include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/icons/icon.png")).to_vec()
}

fn container(manifest: &str, data: &[u8]) -> Vec<u8> {
    let mut body = b"EXIMG1\r\n".to_vec();
    body.extend((manifest.len() as u32).to_be_bytes());
    body.extend(manifest.as_bytes());
    body.extend(data);
    body
}

fn manifest(sizes: &[usize]) -> String {
    let images: Vec<String> = sizes
        .iter()
        .map(|bytes| format!(r#"{{"media_type":"image/png","bytes":{bytes}}}"#))
        .collect();
    format!(
        r#"{{"id":"gen","images":[{}],"cost_usd":"0.13","model":"m"}}"#,
        images.join(",")
    )
}

/// The same container the gateway's Go test pins byte for byte, so the two encoders cannot drift.
const GOLDEN: &str = "4558494d47310d0a000000577b226964223a2269222c22696d61676573223a5b7b226d656469615f74797065223a22696d6167652f706e67222c226279746573223a337d5d2c22636f73745f757364223a22302e31222c226d6f64656c223a226d227d010203";

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect()
}

#[test]
fn the_gateways_golden_container_parses_to_its_image() {
    let response = parse_reply(unhex(GOLDEN)).unwrap();
    assert_eq!(response.cost_usd.as_deref(), Some("0.1"));
    assert_eq!(response.images.len(), 1);
    assert_eq!(response.images[0].media_type, "image/png");
    assert_eq!(response.images[0].raw.as_deref(), Some(&[1u8, 2, 3][..]));
}

#[test]
fn both_forms_of_the_same_answer_decode_to_the_same_images() {
    let png = png();
    let json = format!(
        r#"{{"images":[{{"media_type":"image/png","b64":"{0}"}},{{"media_type":"image/png","b64":"{0}"}}],"cost_usd":"0.13"}}"#,
        STANDARD.encode(&png)
    );
    let both = [png.clone(), png.clone()].concat();
    let binary = container(&manifest(&[png.len(), png.len()]), &both);
    let from_json = decode_all(parse_reply(json.into_bytes()).unwrap(), 2).unwrap();
    let from_binary = decode_all(parse_reply(binary).unwrap(), 2).unwrap();
    assert_eq!(from_json.len(), 2);
    for (a, b) in from_json.iter().zip(&from_binary) {
        assert_eq!(a.bytes, b.bytes);
        assert_eq!(a.mime, b.mime);
    }
}

#[test]
fn a_partial_answer_keeps_its_evidence_in_the_binary_form() {
    let png = png();
    let manifest = format!(
        r#"{{"id":"g","images":[{{"media_type":"image/png","bytes":{}}}],"cost_usd":"0.13","status":"partial","requested":2,"failure_code":"quota_exceeded"}}"#,
        png.len()
    );
    let response = parse_reply(container(&manifest, &png)).unwrap();
    assert!(response.is_partial());
    assert_eq!(decode_all(response, 2).unwrap().len(), 1);
}

#[test]
fn json_that_is_not_an_answer_is_refused() {
    for body in [&b""[..], b"not json", b"{\"images\": 7}", b"EXIMG1"] {
        assert!(parse_reply(body.to_vec()).is_err(), "{body:?}");
    }
    let missing_b64 = br#"{"images":[{"media_type":"image/png"}],"cost_usd":"0.13"}"#;
    let err = parse_reply(missing_b64.to_vec())
        .err()
        .expect("missing b64 must fail parse_reply");
    assert_eq!(err.code, "cloud_response_invalid");
}

#[test]
fn a_container_with_the_wrong_shape_is_refused_before_anything_is_trusted() {
    let m = manifest(&[3]);
    let ok = container(&m, &[1, 2, 3]);
    assert!(parse_reply(ok.clone()).is_ok());
    // Missing bytes, trailing bytes, a manifest that runs past the body, or one that is too large.
    assert!(parse_reply(container(&m, &[1, 2])).is_err(), "short");
    assert!(
        parse_reply(container(&m, &[1, 2, 3, 4])).is_err(),
        "trailing"
    );
    let mut oversized = b"EXIMG1\r\n".to_vec();
    oversized.extend(u32::MAX.to_be_bytes());
    oversized.extend(b"{}");
    assert!(parse_reply(oversized).is_err(), "manifest past the body");
    let big = format!("{{\"pad\":\"{}\"}}", "x".repeat(70 * 1024));
    assert!(
        parse_reply(container(&big, &[])).is_err(),
        "manifest over its bound"
    );
    assert!(parse_reply(ok[..10].to_vec()).is_err(), "truncated header");
    assert!(
        parse_reply(container(&manifest(&[0]), &[])).is_err(),
        "empty image"
    );
    assert!(
        parse_reply(container(&manifest(&[1; 5]), &[0; 5])).is_err(),
        "too many images"
    );
    let huge = manifest(&[usize::MAX / 2, usize::MAX / 2, 5]);
    assert!(
        parse_reply(container(&huge, &[0; 8])).is_err(),
        "declared sizes that overflow"
    );
    assert!(
        parse_reply(container(&manifest(&[60 * 1024 * 1024]), &[0; 8])).is_err(),
        "over the per-image cap"
    );
    assert!(
        parse_reply(container("{\"images\":[", &[])).is_err(),
        "unparseable manifest"
    );
}

#[test]
fn a_binary_image_whose_bytes_are_not_the_declared_type_is_still_refused() {
    let response = Response {
        images: vec![Image {
            media_type: "image/jpeg".into(),
            b64: String::new(),
            raw: Some(png()),
        }],
        cost_usd: None,
        status: None,
        requested: None,
        failure_code: None,
    };
    assert!(
        decode_all(response, 1).is_err(),
        "validation is the same as for base64"
    );
}
