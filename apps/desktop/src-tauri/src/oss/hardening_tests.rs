//! Credential file, `.env` rewrite and partial-record behavior for Open-Source Mode.

use std::fs;
use std::path::Path;

use super::env_file::{rewrite_env_contents, sync_configured_env_file, update_env_file};
use super::store::{self, ProviderSecretState, FILE_NAME};
use super::token;

fn token_path(dir: &Path) -> std::path::PathBuf {
    dir.join("nested").join(token::FILE_NAME)
}

#[test]
fn token_is_minted_once_as_a_private_csprng_secret() {
    let dir = tempfile::tempdir().unwrap();
    let path = token_path(dir.path());
    let first = token::load_or_create(&path).unwrap();
    assert!(
        token::is_valid(&first),
        "64 lower-case hex characters: {first}"
    );
    assert_eq!(token::load_or_create(&path).unwrap(), first);
    assert_ne!(first, "oss-local-token");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    let other = tempfile::tempdir().unwrap();
    assert_ne!(
        token::load_or_create(&token_path(other.path())).unwrap(),
        first
    );
}

#[test]
fn concurrent_first_boots_converge_on_one_token() {
    let dir = tempfile::tempdir().unwrap();
    let path = token_path(dir.path());
    let handles: Vec<_> = (0..16)
        .map(|_| {
            let path = path.clone();
            std::thread::spawn(move || token::load_or_create(&path).unwrap())
        })
        .collect();
    let tokens: Vec<String> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert!(tokens.iter().all(|t| t == &tokens[0]), "{tokens:?}");
}

#[test]
fn invalid_token_files_are_replaced() {
    for (name, content) in [
        ("short", "abc123\n".to_owned()),
        ("non-hex", "z".repeat(64)),
        ("uppercase", "A".repeat(64)),
        ("empty", String::new()),
        ("oversized", "a".repeat(300)),
        ("public constant", "oss-local-token".to_owned()),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(token::FILE_NAME);
        fs::write(&path, content).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        }
        let minted = token::load_or_create(&path).unwrap();
        assert!(token::is_valid(&minted), "{name}");
        assert_eq!(token::read(&path).unwrap(), minted, "{name}");
    }
}

#[cfg(unix)]
#[test]
fn a_loose_mode_token_is_regenerated_and_a_symlink_is_never_followed() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(token::FILE_NAME);
    let leaked = token::load_or_create(&path).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    let fresh = token::load_or_create(&path).unwrap();
    assert_ne!(fresh, leaked, "a world-readable token must be replaced");
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );

    let victim = dir.path().join("victim");
    let planted = "a".repeat(64);
    fs::write(&victim, &planted).unwrap();
    fs::set_permissions(&victim, fs::Permissions::from_mode(0o600)).unwrap();
    let linked = dir.path().join("linked.token");
    std::os::unix::fs::symlink(&victim, &linked).unwrap();
    assert!(
        token::read(&linked).is_err(),
        "a symlinked token file is refused"
    );
    let minted = token::load_or_create(&linked).unwrap();
    assert_ne!(minted, planted, "the symlink target is never adopted");
    assert!(!fs::symlink_metadata(&linked)
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        fs::read_to_string(&victim).unwrap(),
        planted,
        "target untouched"
    );
}

#[test]
fn token_path_honors_the_override() {
    let root = Path::new("/data");
    assert_eq!(token::path_for(root, None), root.join(token::FILE_NAME));
    assert_eq!(
        token::path_for(root, Some("".as_ref())),
        root.join(token::FILE_NAME)
    );
    assert_eq!(
        token::path_for(root, Some("/qa/x.token".as_ref())),
        Path::new("/qa/x.token")
    );
}

#[test]
fn env_rewrite_clears_every_gemini_alias_together() {
    let original = "A=1\nGOOGLE_GEMINI_API_KEY=old\nGEMINI_API_KEY=old\nexport GOOGLE_API_KEY=old\nOPENROUTER_API_KEY=keep\n";
    let cleared = rewrite_env_contents(original, None, Some("keep")).unwrap();
    assert_eq!(
        cleared,
        "A=1\nGOOGLE_GEMINI_API_KEY=\nGEMINI_API_KEY=\nexport GOOGLE_API_KEY=\nOPENROUTER_API_KEY=keep\n"
    );
    let saved = rewrite_env_contents(original, Some("AIzaNew1234567890"), None).unwrap();
    assert!(saved.contains("GEMINI_API_KEY=AIzaNew1234567890\n"));
    assert!(saved.contains("export GOOGLE_API_KEY=AIzaNew1234567890\n"));
    assert!(saved.contains("OPENROUTER_API_KEY=\n"));
}

#[test]
fn env_rewrite_never_appends_alias_lines_that_were_absent() {
    let out = rewrite_env_contents("FOO=bar\n", None, None).unwrap();
    assert_eq!(
        out,
        "FOO=bar\nGOOGLE_GEMINI_API_KEY=\nOPENROUTER_API_KEY=\n"
    );
}

#[cfg(unix)]
#[test]
fn env_file_is_written_private_and_a_symlinked_env_is_refused() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let env = dir.path().join(".env");
    fs::write(&env, "GEMINI_API_KEY=old\n").unwrap();
    fs::set_permissions(&env, fs::Permissions::from_mode(0o644)).unwrap();
    update_env_file(&env, None, None).unwrap();
    assert_eq!(
        fs::read_to_string(&env).unwrap(),
        "GEMINI_API_KEY=\nGOOGLE_GEMINI_API_KEY=\nOPENROUTER_API_KEY=\n"
    );
    assert_eq!(
        fs::metadata(&env).unwrap().permissions().mode() & 0o777,
        0o600
    );

    let target = dir.path().join("target.env");
    fs::write(&target, "GEMINI_API_KEY=keepme\n").unwrap();
    let link = dir.path().join("linked.env");
    std::os::unix::fs::symlink(&target, &link).unwrap();
    assert!(
        update_env_file(&link, None, None).is_err(),
        "update refuses a symlink"
    );
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        "GEMINI_API_KEY=keepme\n"
    );
    // The environment-driven entry point refuses it too, without touching the target.
    std::env::set_var("EXEC_ENV_FILE", &link);
    sync_configured_env_file(true, None, None);
    std::env::remove_var("EXEC_ENV_FILE");
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        "GEMINI_API_KEY=keepme\n"
    );
}

#[test]
fn a_malformed_entry_never_discards_its_valid_sibling() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(FILE_NAME);
    let cases = [
        // oversized key on gemini, openrouter explicitly cleared
        (
            format!(
                r#"{{"gemini":{{"state":"set","api_key":"{}"}},"openrouter":{{"state":"cleared"}}}}"#,
                "k".repeat(600)
            ),
            true,
        ),
        // control character in the key
        (
            r#"{"gemini":{"state":"set","api_key":"bad\nkey"},"openrouter":{"state":"cleared"}}"#
                .to_owned(),
            true,
        ),
        (
            r#"{"gemini":{"state":"set","api_key":"bad\u0081key"},"openrouter":{"state":"cleared"}}"#
                .to_owned(),
            true,
        ),
        // wrong shape entirely
        (
            r#"{"gemini":42,"openrouter":{"state":"cleared"}}"#.to_owned(),
            true,
        ),
    ];
    for (json, _) in cases {
        fs::write(&path, json).unwrap();
        let record = store::load(&path);
        assert_eq!(record.gemini, None, "the bad entry falls back to None");
        assert_eq!(
            record.openrouter,
            Some(ProviderSecretState::Cleared),
            "sibling Cleared is preserved"
        );
        assert!(
            path.exists(),
            "an entry-level problem must not quarantine the file"
        );
        assert!(!path.with_extension("json.corrupt").exists());
    }
    fs::write(&path, r#"{"gemini":{"state":"set","api_key":"good-key"},"openrouter":{"state":"set","api_key":"bad\u0000"}}"#).unwrap();
    let record = store::load(&path);
    assert_eq!(
        record.gemini,
        Some(ProviderSecretState::Set {
            api_key: "good-key".into()
        })
    );
    assert_eq!(record.openrouter, None);
}

#[test]
fn genuinely_invalid_top_level_json_is_quarantined() {
    for (name, body) in [
        ("garbage", "{not json"),
        ("array", "[1,2]"),
        ("scalar", "7"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        fs::write(&path, body).unwrap();
        let record = store::load(&path);
        assert_eq!((record.gemini, record.openrouter), (None, None), "{name}");
        assert!(!path.exists(), "{name}: moved aside");
        assert!(path.with_extension("json.corrupt").exists(), "{name}");
    }
}
