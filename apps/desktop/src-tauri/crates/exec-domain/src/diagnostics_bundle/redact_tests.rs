use super::redact;

fn clean(input: &str, leaked: &str) {
    let out = redact(input);
    assert!(!out.contains(leaked), "leaked {leaked:?} in {out:?}");
}

#[test]
fn masks_credentials_in_every_common_shape() {
    clean("Authorization: Bearer abcdef1234567890", "abcdef1234567890");
    clean(
        "Authorization: Basic dXNlcjpwYXNzd29yZA==",
        "dXNlcjpwYXNzd29yZA",
    );
    clean(
        "jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.c2lnbmF0dXJl1",
        "eyJzdWIi",
    );
    clean("key sk-proj-abcdefghijklmnop1234", "abcdefghijklmnop1234");
    clean(
        "pat ghp_abcdefghijklmnopqrstuv1234",
        "abcdefghijklmnopqrstuv1234",
    );
    clean("aws AKIAABCDEFGHIJKLMNOP", "AKIAABCDEFGHIJKLMNOP");
    clean("https://me:hunter2@example.com/x", "hunter2");
    clean("GET /cb?code=abc123&state=ok", "abc123");
    clean("api_key=plainvalue other=1", "plainvalue");
    clean(r#"{"password":"p w with spaces"}"#, "with spaces");
    clean(r#"msg "{\"token\":\"escaped-secret\"}""#, "escaped-secret");
    clean("client_secret: 'quoted-secret'", "quoted-secret");
}

#[test]
fn keeps_the_key_name_and_marks_the_value() {
    assert_eq!(redact("token=abc"), "token=<redacted>");
    assert_eq!(redact(r#"{"token":"abc"}"#), r#"{"token":"<redacted>"}"#);
}

#[test]
fn masks_emails_and_home_directory_names() {
    assert_eq!(redact("by jane.doe+x@mail.example.org"), "by <email>");
    assert_eq!(
        redact("/Users/jane/Library/Logs/Exec/a.log"),
        "/Users/<user>/Library/Logs/Exec/a.log"
    );
    assert_eq!(redact("/home/jane/.cache"), "/home/<user>/.cache");
}

#[test]
fn leaves_diagnostic_evidence_alone() {
    let line =
        "2026-12-05T10:00:00Z ERROR pty exit code=137 pid=4242 peer=10.0.0.5 sha=3f2a9c0de1b4";
    assert_eq!(redact(line), line);
}

#[test]
fn is_idempotent() {
    let once = redact("token=abc /Users/jane/x a@b.co");
    assert_eq!(redact(&once), once);
}
