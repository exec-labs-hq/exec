use super::*;

fn encoded(message: &HostToVoiceInput) -> serde_json::Value {
    serde_json::from_str(encode_host_message(message).trim_end()).unwrap()
}

#[test]
fn a_screen_image_is_written_exactly_as_the_host_reads_it() {
    let message = host::screen_image("/9j/".into()).unwrap();
    assert_eq!(
        encoded(&message),
        serde_json::json!({ "t": "screen_image", "mime_type": "image/jpeg", "data": "/9j/" })
    );
}

#[test]
fn a_screen_image_the_host_would_drop_is_refused_here() {
    assert!(host::screen_image(String::new()).is_none());
    assert!(host::screen_image("A".repeat(host::MAX_SCREEN_IMAGE_CHARS)).is_some());
    assert!(host::screen_image("A".repeat(host::MAX_SCREEN_IMAGE_CHARS + 1)).is_none());
}

/// The two sides must agree on the largest picture, or one of them silently drops what the other sends.
#[test]
fn the_screen_image_limit_matches_the_hosts() {
    let source = include_str!("../../../../../packages/core/src/voice-input/screenImage.ts");
    let expected = format!(
        "MAX_SCREEN_IMAGE_CHARS = {}",
        host::MAX_SCREEN_IMAGE_CHARS
            .to_string()
            .as_bytes()
            .rchunks(3)
            .rev()
            .map(|chunk| std::str::from_utf8(chunk).unwrap())
            .collect::<Vec<_>>()
            .join("_")
    );
    assert!(source.contains(&expected), "{expected}");
}
