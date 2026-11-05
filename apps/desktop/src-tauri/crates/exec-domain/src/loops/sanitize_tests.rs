use super::*;

#[test]
fn url_credentials_are_removed_but_the_host_stays() {
    let text = sanitize_error(
        "fatal: unable to access 'https://user:ghp_abc123@github.com/acme/repo.git/': 403",
        None,
        400,
    );
    assert!(!text.contains("ghp_abc123") && !text.contains("user:"));
    assert!(text.contains("github.com/acme/repo.git"));
}

#[test]
fn bearer_tokens_and_authorization_values_are_removed() {
    let text = sanitize_error("401 Authorization: Bearer abc.def.ghi rejected", None, 400);
    assert!(!text.contains("abc.def.ghi"), "{text}");
    assert!(text.contains(REDACTED));
    let basic = sanitize_error("header authorization: Basic dXNlcjpwYXNz failed", None, 400);
    assert!(!basic.contains("dXNlcjpwYXNz"), "{basic}");
}

#[test]
fn named_secrets_and_known_key_formats_are_removed() {
    let text = sanitize_error(
        "set --token=abc123 api_key:zzz and OPENAI sk-live-123456 then github_pat_11AAA",
        None,
        400,
    );
    for secret in ["abc123", "zzz", "sk-live-123456", "github_pat_11AAA"] {
        assert!(!text.contains(secret), "{secret} leaked in {text}");
    }
}

#[test]
fn the_home_folder_shows_as_a_tilde_and_a_bare_slash_is_left_alone() {
    let text = sanitize_error("ENOENT /Users/ada/code/app/file", Some("/Users/ada"), 400);
    assert_eq!(text, "ENOENT ~/code/app/file");
    assert_eq!(sanitize_error("path /x", Some("/"), 400), "path /x");
}

#[test]
fn control_characters_collapse_and_length_is_bounded_on_characters() {
    assert_eq!(sanitize_error("a\u{0}b\n\n  c\td", None, 400), "a b c d");
    let long = "é".repeat(500);
    let cut = sanitize_error(&long, None, 400);
    assert_eq!(cut.chars().count(), 400);
    assert!(cut.ends_with('…'));
}

#[test]
fn plain_errors_pass_through_unchanged() {
    let text = "could not resolve host: github.com";
    assert_eq!(sanitize_error(text, None, 400), text);
}

#[test]
fn spaced_credential_values_are_removed_without_touching_prose() {
    for (input, secret) in [
        ("login failed password: hunter2", "hunter2"),
        ("bad token: abc", "abc"),
        (
            "body {\"password\": \"hunter2\", \"user\": \"ada\"}",
            "hunter2",
        ),
        ("body {\"token\":\"abc123\"}", "abc123"),
        ("OPENAI_API_KEY=zzz123 failed", "zzz123"),
        ("GITHUB_TOKEN: zzz123 failed", "zzz123"),
        ("export AWS_SECRET=zzz123", "zzz123"),
    ] {
        let text = sanitize_error(input, None, 400);
        assert!(!text.contains(secret), "{secret} leaked in {text}");
        assert!(text.contains(REDACTED), "{text}");
    }
    let kept = sanitize_error(
        "body {\"password\": \"hunter2\", \"user\": \"ada\"}",
        None,
        400,
    );
    assert!(kept.contains("ada"), "{kept}");
}

#[test]
fn wrapped_known_key_prefixes_are_removed() {
    for input in [
        "key `sk-live-123456`, retry",
        "key \"ghp_abc123\".",
        "key (sk-proj-999) bad",
        "key 'github_pat_11AAA'; bad",
        "list [AKIAABCDEFGHIJ, x]",
    ] {
        let text = sanitize_error(input, None, 400);
        for secret in ["sk-live", "ghp_abc", "sk-proj", "github_pat", "AKIAABC"] {
            assert!(!text.contains(secret), "{secret} leaked in {text}");
        }
        assert!(text.contains(REDACTED), "{text}");
    }
    assert_eq!(
        sanitize_error("see `docs/task-list` and a-sk-b", None, 400),
        "see `docs/task-list` and a-sk-b"
    );
}
