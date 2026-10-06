use super::client_cache::ClientTokenCache;
use super::*;
use exec_daemon::accounts::private_file::PrivateDirectory;
use std::path::PathBuf;
use std::time::Duration;

#[path = "credential_reset_tests.rs"]
mod reset_tests;

const HOST: &str = "clerk.example.test";

struct Root(PathBuf);
impl Root {
    fn new() -> Self {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("exec-client-{}", uuid::Uuid::new_v4()));
        Self(root)
    }
}
impl Drop for Root {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn persisted_clerk_client_restores_across_native_process_owners() {
    let root = Root::new();
    let first = AuthService::with_storage(&root.0);
    assert_eq!(first.client_tokens.get(HOST).unwrap(), None);
    first
        .save_client_credential(HOST, "client-first".into(), first.transition_epoch())
        .unwrap();
    let restored = AuthService::with_storage(&root.0);
    assert_eq!(
        restored.client_tokens.get(HOST).unwrap().as_deref(),
        Some("client-first")
    );
    restored
        .save_client_credential(HOST, "client-rotated".into(), restored.transition_epoch())
        .unwrap();
    let restarted = AuthService::with_storage(&root.0);
    assert_eq!(
        restarted.client_tokens.get(HOST).unwrap().as_deref(),
        Some("client-rotated")
    );
}

#[test]
fn clear_fences_delayed_network_saves_and_removes_restoration_credential() {
    let root = Root::new();
    let service = AuthService::with_storage(&root.0);
    service.bind_clerk_fapi_host(HOST).unwrap();
    let started_epoch = service.transition_epoch();
    service
        .save_client_credential(HOST, "before-logout".into(), started_epoch)
        .unwrap();
    {
        let _guard = service.transition_lock.lock().unwrap();
        service.clear_client_credential_locked().unwrap();
    }
    assert_eq!(
        service.save_client_credential(HOST, "late-response".into(), started_epoch),
        Err("auth_stale".into())
    );
    let restarted = AuthService::with_storage(&root.0);
    assert_eq!(restarted.client_tokens.get(HOST).unwrap(), None);
}

#[test]
fn missing_cache_is_loaded_once_and_uncertain_reads_are_retried() {
    let cache = ClientTokenCache::new(None);
    assert_eq!(cache.load_with(|| Ok(None)).unwrap(), None);
    assert_eq!(
        cache
            .load_with(|| panic!("a known missing file must not be reread"))
            .unwrap(),
        None
    );
    let cache = ClientTokenCache::new(None);
    assert_eq!(
        cache.load_with(|| Err("auth_storage_read".into())),
        Err("auth_storage_read".into())
    );
    assert_eq!(
        cache
            .load_with(|| Ok(Some("recovered".into())))
            .unwrap()
            .as_deref(),
        Some("recovered")
    );
}

#[test]
fn clerk_instances_and_build_environments_do_not_share_saved_credentials() {
    let root = Root::new();
    let first = ClientTokenCache::new(Some(root.0.join("development")));
    first.save(HOST, "development-client".into()).unwrap();
    let other_host = ClientTokenCache::new(Some(root.0.join("development")));
    assert_eq!(other_host.get("other.clerk.example.test").unwrap(), None);
    let release = ClientTokenCache::new(Some(root.0.join("production")));
    assert_eq!(release.get(HOST).unwrap(), None);
}

#[test]
fn malformed_record_is_preserved_until_explicit_reset() {
    let root = Root::new();
    let cache = ClientTokenCache::new(Some(root.0.clone()));
    cache.save(HOST, "old".into()).unwrap();
    use sha2::{Digest, Sha256};
    let directory = PrivateDirectory::open(
        &root
            .0
            .join(format!("{:x}", Sha256::digest(HOST.as_bytes()))),
    )
    .unwrap();
    directory
        .write("clerk-client.json", b"malformed", 72 * 1024)
        .unwrap();
    let cache = ClientTokenCache::new(Some(root.0.clone()));
    assert_eq!(cache.get(HOST), Err("auth_storage_invalid".into()));
    assert_eq!(
        cache.save(HOST, "automatic-response".into()),
        Err("auth_storage_invalid".into())
    );
    assert_eq!(
        directory
            .read("clerk-client.json", 72 * 1024)
            .unwrap()
            .unwrap(),
        b"malformed"
    );
    cache.clear(Some(HOST)).unwrap();
    assert_eq!(
        directory.read("clerk-client.json", 72 * 1024).unwrap(),
        None
    );
}

#[test]
fn logout_tombstone_never_restores_a_token_if_file_cleanup_is_interrupted() {
    let root = Root::new();
    let file = super::client_file::ClientFile::new(&root.0, HOST);
    file.write(Some("before-logout")).unwrap();
    file.write(None).unwrap();
    // Simulate stopping before deletion, after the durable tombstone commit.
    assert_eq!(
        super::client_file::ClientFile::new(&root.0, HOST)
            .read()
            .unwrap(),
        None
    );
}

#[test]
fn invalid_saved_token_reports_a_recoverable_storage_error_without_overwrite() {
    for token in [
        String::new(),
        "x".repeat(super::client_commands::CLERK_CLIENT_TOKEN_MAX_BYTES + 1),
    ] {
        let root = Root::new();
        let file = super::client_file::ClientFile::new(&root.0, HOST);
        file.write(Some(&token)).unwrap();
        let cache = ClientTokenCache::new(Some(root.0.clone()));
        assert_eq!(cache.get(HOST), Err("auth_storage_invalid".into()));
        assert_eq!(
            cache.save(HOST, "automatic-response".into()),
            Err("auth_storage_invalid".into())
        );
        assert_eq!(file.read(), Err("auth_storage_invalid".into()));
        cache.clear(Some(HOST)).unwrap();
        cache.save(HOST, "after-reset".into()).unwrap();
        assert_eq!(file.read().unwrap().as_deref(), Some("after-reset"));
    }
}

#[test]
fn unchanged_token_leaves_the_saved_record_unmodified() {
    let root = Root::new();
    let cache = ClientTokenCache::new(Some(root.0.clone()));
    cache.save(HOST, "same".into()).unwrap();
    use sha2::{Digest, Sha256};
    let file = root
        .0
        .join(format!("{:x}", Sha256::digest(HOST.as_bytes())))
        .join("clerk-client.json");
    let before = std::fs::metadata(&file).unwrap().modified().unwrap();
    std::thread::sleep(Duration::from_millis(5));
    cache.save(HOST, "same".into()).unwrap();
    assert_eq!(
        std::fs::metadata(&file).unwrap().modified().unwrap(),
        before
    );
}
