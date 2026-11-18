//! The `RegexSet` pre-filter must never change a single output byte.

use super::*;

/// The previous implementation: the ordered pattern loop always runs.
fn reference_scrub(raw: &str, home: Option<&str>, workspace: Option<&str>) -> RedactionResult {
    let mut content = raw.to_string();
    if let Some(ws) = workspace {
        if !ws.is_empty() && content.contains(ws) {
            content = content.replace(ws, ".");
        }
    }
    if let Some(home) = home {
        if !home.is_empty() && content.contains(home) {
            content = content.replace(home, "~");
        }
    }
    let assigned: Vec<String> = assigned_secret()
        .captures_iter(&content)
        .filter_map(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .filter(|v| v.len() >= MIN_SWEPT_VALUE_LEN && v != REDACTED)
        .collect();
    for pattern in &get_secret_patterns().each {
        content = pattern.replace_all(&content, REDACTED).to_string();
    }
    content = assigned_secret()
        .replace_all(&content, |caps: &regex::Captures| {
            let whole = caps.get(0).expect("group 0");
            let value = caps.get(1).expect("group 1");
            if value.as_str().len() < MIN_SWEPT_VALUE_LEN || value.as_str() == REDACTED {
                return whole.as_str().to_string();
            }
            let prefix_len = value.start() - whole.start();
            format!("{}{}", &whole.as_str()[..prefix_len], REDACTED)
        })
        .to_string();
    for secret in &assigned {
        content = content.replace(secret.as_str(), REDACTED);
    }
    let was_truncated = content.len() > MAX_EVENT_BYTES;
    if was_truncated {
        let end = floor_boundary(&content, MAX_EVENT_BYTES);
        content.truncate(end);
        content.push_str("\n...[TRUNCATED]");
    }
    RedactionResult {
        content,
        was_truncated,
    }
}

fn corpus() -> Vec<String> {
    let mut texts: Vec<String> = [
        "",
        "plain ordinary text with nothing to hide",
        "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
        "Authorization: Bearer abc.def-ghi_jkl~mno+pqr/stu=",
        "Authorization: Basic dXNlcjpwYXNzd29yZA==",
        "key sk-abcdefghijklmnopqrstuvwxyz0123",
        "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
        "gho_abcdefghijklmnopqrstuvwxyz0123456789",
        "xoxb-1234567890-1234567890-abcDEF",
        "AKIAABCDEFGHIJKLMNOP",
        r#"{"api_key": "abcdefgh12345", "secret":"zzzzzzzzzz"}"#,
        "password: 'hunter2hunter2' and 'api-key' = 'abcdefghij'",
        "token=expired and the token expired",
        "export password=hunter2hunter2 then hunter2hunter2 again",
        "bearer bearer sk-aaaaaaaaaaaaaaaaaaaaaaaa [REDACTED] password=[REDACTED]",
        "/work/project/src/lib.rs and /home/dev/.config via Bearer tok123",
        "unicode €€€ secret=\"verylongsecretvalue\" ünïcode",
    ]
    .iter()
    .map(|text| text.to_string())
    .collect();
    let mut oversized = "x".repeat(MAX_EVENT_BYTES - 12);
    oversized.push_str(" password=hunter2hunter2hunter2 tail");
    texts.push(oversized);
    texts.push("€".repeat(MAX_EVENT_BYTES));
    texts
}

#[test]
fn the_set_and_the_ordered_patterns_agree_on_every_text() {
    let patterns = get_secret_patterns();
    assert_eq!(patterns.any.len(), patterns.each.len());
    for text in corpus() {
        let ordered = patterns.each.iter().any(|pattern| pattern.is_match(&text));
        assert_eq!(patterns.any.is_match(&text), ordered);
    }
}

#[test]
fn skipping_the_loop_is_identical_when_the_set_does_not_match() {
    let patterns = get_secret_patterns();
    for text in corpus() {
        if patterns.any.is_match(&text) {
            continue;
        }
        let looped = patterns.each.iter().fold(text.clone(), |content, pattern| {
            pattern.replace_all(&content, REDACTED).to_string()
        });
        assert_eq!(looped, text);
    }
}

#[test]
fn scrub_output_is_byte_for_byte_the_previous_output() {
    let home = Some("/home/dev");
    let workspace = Some("/work/project");
    for text in corpus() {
        for (home, workspace) in [
            (None, None),
            (home, None),
            (None, workspace),
            (home, workspace),
        ] {
            let actual = scrub_secrets(&text, home, workspace);
            let expected = reference_scrub(&text, home, workspace);
            assert_eq!(actual.content, expected.content);
            assert_eq!(actual.was_truncated, expected.was_truncated);
        }
    }
}
