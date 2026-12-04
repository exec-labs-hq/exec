use std::fs;

use super::api_sync::resolve_loopback_providers_url;
use super::env_file::{rewrite_env_contents, update_env_file};
use super::store::{OptionalField, OssProvidersPatch, FILE_NAME};
use super::{
    is_oss_mode, masked_hint, parse_oss_mode, with_test_oss_mode, OssProviderSource, OssState,
};

fn env_map(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
    move |key| {
        pairs
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, v)| (*v).to_owned())
    }
}

#[test]
fn parse_oss_mode_accepts_only_trimmed_one_or_true_case_insensitive() {
    for truthy in ["1", "true", "TRUE", " True ", "\t1\n"] {
        assert!(parse_oss_mode(Some(truthy)), "expected true for {truthy:?}");
    }
    for falsy in [
        None,
        Some(""),
        Some("0"),
        Some("false"),
        Some("FALSE"),
        Some("yes"),
        Some("on"),
    ] {
        assert!(!parse_oss_mode(falsy), "expected false for {falsy:?}");
    }
    with_test_oss_mode(Some(true), || assert!(is_oss_mode()));
    with_test_oss_mode(Some(false), || assert!(!is_oss_mode()));
}

#[test]
fn masked_hint_fully_masks_keys_shorter_than_sixteen_characters() {
    for short in ["", "a", "short", "1234567", "12345678", "123456789012345"] {
        assert_eq!(
            masked_hint(short),
            "********",
            "{short:?} must show no plaintext"
        );
    }
    assert_eq!(masked_hint("1234567890123456"), "****3456");
    assert_eq!(masked_hint("  AIzaSyTestKey9876  "), "****9876");
    for secret in [
        "a",
        "abcd",
        "1234567",
        "AIzaSySecretKey7f9a",
        "sk-or-v1-0123456789abcdef",
    ] {
        let hint = masked_hint(secret);
        assert!(
            !hint.contains(secret),
            "hint {hint} leaked full secret {secret}"
        );
        assert!(hint.is_ascii(), "hint must use ASCII asterisks");
    }
}

#[test]
fn three_state_resolution_saved_overrides_env_and_cleared_masks_startup_env() {
    let dir = tempfile::tempdir().unwrap();
    let state = OssState::open_with_env(
        dir.path(),
        true,
        env_map(&[
            ("GEMINI_API_KEY", "AIzaFallbackGemini1111"),
            ("GOOGLE_API_KEY", "AIzaIgnoredLowerPriority2222"),
            ("OPENROUTER_API_KEY", "sk-or-v1-env-key-3333"),
        ]),
    );

    // 1. Untouched (null/omitted): falls back to startup env with priority order.
    let initial = state.status();
    assert!(initial.oss_mode);
    assert!(initial.gemini.configured);
    assert_eq!(initial.gemini.source, OssProviderSource::Env);
    assert_eq!(initial.gemini.masked_hint.as_deref(), Some("****1111"));
    assert_eq!(initial.openrouter.source, OssProviderSource::Env);
    assert_eq!(initial.openrouter.masked_hint.as_deref(), Some("****3333"));

    // 2. Saved non-empty key overrides env; omitted openrouter stays untouched on Env.
    let patch: OssProvidersPatch =
        serde_json::from_value(serde_json::json!({ "geminiApiKey": "  AIzaSavedOverride9999  " }))
            .unwrap();
    let saved = state.apply_patch(patch).unwrap();
    assert!(saved.status.revision > initial.revision);
    assert_eq!(state.status().revision, saved.status.revision);
    assert_eq!(saved.status.gemini.source, OssProviderSource::Saved);
    assert_eq!(saved.status.gemini.masked_hint.as_deref(), Some("****9999"));
    assert_eq!(
        state.resolved_keys().gemini.as_deref(),
        Some("AIzaSavedOverride9999")
    );
    assert_eq!(saved.status.openrouter.source, OssProviderSource::Env);

    // 3. Clearing OpenRouter transitions to `cleared` and masks startup env even across reload!
    let clear_patch: OssProvidersPatch =
        serde_json::from_value(serde_json::json!({ "openrouterApiKey": null })).unwrap();
    let cleared = state.apply_patch(clear_patch).unwrap();
    assert!(cleared.status.revision > saved.status.revision);
    assert_eq!(state.status().revision, cleared.status.revision);
    assert!(!cleared.status.openrouter.configured);
    assert_eq!(cleared.status.openrouter.source, OssProviderSource::None);
    assert_eq!(cleared.status.openrouter.masked_hint, None);
    assert_eq!(state.resolved_keys().openrouter, None);

    // Reloading from disk with the same startup env still honors `cleared` and `set`.
    let reopened = OssState::open_with_env(
        dir.path(),
        true,
        env_map(&[
            ("GOOGLE_GEMINI_API_KEY", "AIzaEnvAfterReload0000"),
            ("OPENROUTER_API_KEY", "sk-or-v1-env-key-3333"),
        ]),
    );
    let reopened_status = reopened.status();
    assert_eq!(reopened_status.gemini.source, OssProviderSource::Saved);
    assert_eq!(
        reopened_status.gemini.masked_hint.as_deref(),
        Some("****9999")
    );
    assert!(!reopened_status.openrouter.configured);
    assert_eq!(reopened_status.openrouter.source, OssProviderSource::None);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::symlink_metadata(dir.path().join(FILE_NAME))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600, "oss-providers.json must be owner-only 0600");
    }
}

#[test]
fn patch_validation_rejects_newline_nul_and_oversized_keys() {
    let dir = tempfile::tempdir().unwrap();
    let state = OssState::open_with_env(dir.path(), true, env_map(&[]));
    let long_key = "x".repeat(513);

    for bad in [
        "AIzaKey\nINJECTED=1",
        "AIzaKey\rINJECTED=1",
        "AIzaKey\0nul",
        "AIza\u{7f}Key",
        "AIza\u{0081}Key",
        long_key.as_str(),
    ] {
        let err = state
            .apply_patch(OssProvidersPatch {
                gemini_api_key: OptionalField::Value(bad.to_owned()),
                openrouter_api_key: OptionalField::Omitted,
            })
            .err()
            .expect("must reject invalid key");
        assert_eq!(err.code, "invalid_api_key");
    }
}

#[test]
fn env_file_update_preserves_comments_blank_lines_ordering_and_rejects_injection() {
    let dir = tempfile::tempdir().unwrap();
    let env_path = dir.path().join(".env");
    let initial = "\
# Exec local environment
ENV=development

# Google Gemini comment stays untouched
# GOOGLE_GEMINI_API_KEY=commented_example
GOOGLE_GEMINI_API_KEY=old_gemini
DATABASE_URL=postgres://localhost:5433/exec_dev
OPENROUTER_API_KEY=old_openrouter
TRAILING_VAR=keep_me
";
    fs::write(&env_path, initial).unwrap();

    update_env_file(&env_path, Some("AIzaNewGeminiKey1234"), None).unwrap();
    let updated = fs::read_to_string(&env_path).unwrap();
    let expected = "\
# Exec local environment
ENV=development

# Google Gemini comment stays untouched
# GOOGLE_GEMINI_API_KEY=commented_example
GOOGLE_GEMINI_API_KEY=AIzaNewGeminiKey1234
DATABASE_URL=postgres://localhost:5433/exec_dev
OPENROUTER_API_KEY=
TRAILING_VAR=keep_me
";
    assert_eq!(updated, expected);

    // Appends missing keys without disturbing existing lines, and rejects newline/NUL injection.
    let appended =
        rewrite_env_contents("FOO=bar\n", Some("AIzaAppended1234"), Some("sk-or-1234")).unwrap();
    assert_eq!(
        appended,
        "FOO=bar\nGOOGLE_GEMINI_API_KEY=AIzaAppended1234\nOPENROUTER_API_KEY=sk-or-1234\n"
    );
    assert!(update_env_file(&env_path, Some("bad\nFOO=evil"), None).is_err());
    assert!(update_env_file(&env_path, None, Some("bad\rFOO=evil")).is_err());
    assert!(update_env_file(&env_path, Some("bad\0key"), None).is_err());
    assert!(update_env_file(&env_path, Some("bad\u{0081}key"), None).is_err());
    assert_eq!(
        fs::read_to_string(&env_path).unwrap(),
        expected,
        "rejected write must leave existing .env untouched"
    );
}

#[test]
fn loopback_url_guard_allows_only_localhost_ipv4_and_ipv6_loopback() {
    assert_eq!(
        resolve_loopback_providers_url(None).unwrap().as_str(),
        "http://127.0.0.1:8080/v1/oss/providers"
    );
    assert_eq!(
        resolve_loopback_providers_url(Some("http://localhost:8080/"))
            .unwrap()
            .as_str(),
        "http://localhost:8080/v1/oss/providers"
    );
    assert_eq!(
        resolve_loopback_providers_url(Some("http://[::1]:8080"))
            .unwrap()
            .as_str(),
        "http://[::1]:8080/v1/oss/providers"
    );
    assert_eq!(
        resolve_loopback_providers_url(Some("https://api.exec.com")),
        Err("non_loopback_api_host")
    );
}
