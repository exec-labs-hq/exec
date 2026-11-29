//! Unit and security failure-mode tests for SSH catalog, `~/.ssh/config`,
//! `known_hosts` fingerprints, and discrete argv option-injection blocking.

use std::fs;
use std::path::Path;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use ring::hmac;
use tempfile::TempDir;

use super::catalog::{validate_requested_host_id, validate_ssh_key_path, SshHostCatalog};
use super::endpoint::validate_endpoint_fields;
use super::known_hosts::{fingerprint_key_blob, lookup_known_host, pin_known_host};
use super::ssh_config::load_ssh_config_entries;
use super::ssh_route::SshRoute;
use super::types::{SshAuthMethod, SshHostConnectInput, SshHostUpdateInput};

const SAMPLE_ED25519_B64: &str =
    "AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";
const ALT_ED25519_B64: &str =
    "AAAAC3NzaC1lZDI1NTE5AAAAIBz2Gp6rM1vL4wF8yP9qN2xT7kR5dC3jH1sV6bW0eY4u";

fn sample_connect_input(host: &str, port: u16, fp: &str) -> SshHostConnectInput {
    SshHostConnectInput {
        host_id: None,
        label: "Ubuntu Dev VM".into(),
        hostname: host.into(),
        username: "ubuntu".into(),
        port,
        auth_method: SshAuthMethod::Agent,
        expected_fingerprint: fp.into(),
        accept_fingerprint_change: false,
        identity_file: None,
        ssh_config_alias: None,
    }
}

#[test]
fn catalog_enforces_owner_isolation_refuses_local_id_duplicates_and_raw_keys() {
    let dir = TempDir::new().unwrap();
    let home = dir.path().join("home");
    fs::create_dir_all(home.join(".ssh")).unwrap();
    let catalog = SshHostCatalog::open(&dir.path().join("data"), &home).unwrap();

    assert_eq!(
        validate_requested_host_id("local").unwrap_err().code,
        "invalid_host_id"
    );
    assert_eq!(
        validate_requested_host_id("ssh_bad").unwrap_err().code,
        "invalid_host_id"
    );

    assert!(validate_ssh_key_path("-----BEGIN OPENSSH PRIVATE KEY-----\nabc", &home).is_err());
    assert!(validate_ssh_key_path("/etc/passwd", &home).is_err());
    assert!(validate_ssh_key_path("~/.ssh/../id_ed25519", &home).is_err());
    assert!(validate_ssh_key_path("-oProxyCommand=id", &home).is_err());
    let valid_key = validate_ssh_key_path("~/.ssh/id_ed25519", &home).unwrap();
    assert_eq!(valid_key, home.join(".ssh/id_ed25519").to_string_lossy());

    let input = sample_connect_input("10.0.0.15", 22, "SHA256:abc");
    let validated = validate_endpoint_fields(
        &input.hostname,
        &input.username,
        22,
        input.auth_method,
        None,
    )
    .unwrap();
    let (rev1, host_a) = catalog
        .upsert_for_connect("user_owner", &input, &validated, 1_000)
        .unwrap();
    assert_eq!(rev1, 1);
    assert!(host_a.id.starts_with("ssh_") && host_a.id.len() == 20);

    let dup = catalog
        .upsert_for_connect("user_owner", &input, &validated, 1_001)
        .unwrap_err();
    assert_eq!(dup.code, "duplicate_ssh_host");

    let (_, host_b) = catalog
        .upsert_for_connect("user_other", &input, &validated, 1_002)
        .unwrap();
    assert_ne!(host_a.id, host_b.id);
    assert_eq!(catalog.list_for_user("user_owner").unwrap().1.len(), 1);

    assert_eq!(
        catalog
            .get_for_user("user_other", &host_a.id)
            .unwrap_err()
            .code,
        "unauthorized"
    );
    let bad_upd = SshHostUpdateInput {
        host_id: host_a.id.clone(),
        expected_revision: None,
        label: Some("Hijacked".into()),
        computer_use_opt_in: None,
    };
    assert_eq!(
        catalog
            .apply_update("user_other", &bad_upd, 2_000)
            .unwrap_err()
            .code,
        "unauthorized"
    );
    assert_eq!(
        catalog
            .remove_for_user("user_other", &host_a.id)
            .unwrap_err()
            .code,
        "unauthorized"
    );
}

#[test]
fn endpoint_and_argv_builder_reject_option_injection_and_pass_double_dash() {
    for bad in [
        "-oProxyCommand=sh -c id",
        "-Jattacker@evil",
        "host with spaces",
        "host;rm -rf /",
        "host\nnewline",
    ] {
        assert!(validate_endpoint_fields(bad, "ubuntu", 22, SshAuthMethod::Agent, None).is_err());
        assert!(validate_endpoint_fields("10.0.0.1", bad, 22, SshAuthMethod::Agent, None).is_err());
        assert!(validate_endpoint_fields(
            "10.0.0.1",
            "ubuntu",
            22,
            SshAuthMethod::SshConfig,
            Some(bad)
        )
        .is_err());
    }
    assert!(validate_endpoint_fields("10.0.0.1", "ubuntu", 0, SshAuthMethod::Agent, None).is_err());

    let dir = TempDir::new().unwrap();
    let home = dir.path().join("home");
    fs::create_dir_all(home.join(".ssh")).unwrap();
    let catalog = SshHostCatalog::open(&dir.path().join("data"), &home).unwrap();
    let mut input = sample_connect_input("dev.example.com", 2222, "SHA256:test");
    input.auth_method = SshAuthMethod::IdentityFile;
    input.identity_file = Some("~/.ssh/exec_ed25519".into());
    let validated = validate_endpoint_fields(
        &input.hostname,
        &input.username,
        2222,
        input.auth_method,
        None,
    )
    .unwrap();
    let (_, stored) = catalog
        .upsert_for_connect("user_1", &input, &validated, 100)
        .unwrap();

    let route = SshRoute::build(
        validated,
        stored.auth_method,
        stored.identity_file.as_deref(),
        &home,
    )
    .unwrap();
    let argv = route
        .live_args(
            Path::new("/tmp/app_known_hosts"),
            &["~/.local/share/exec/runner/current/bin/execd", "ssh-stdio"],
        )
        .unwrap();
    let dd_pos = argv.iter().position(|a| a == "--").expect("must pass `--`");
    assert_eq!(argv[dd_pos + 1], "dev.example.com");
    assert!(argv[..dd_pos]
        .windows(2)
        .any(|pair| pair == ["-F", "/dev/null"]));
    assert!(argv[..dd_pos].contains(&"GlobalKnownHostsFile=/dev/null".to_owned()));
    assert!(argv[..dd_pos].contains(&"StrictHostKeyChecking=yes".to_string()));
    assert!(argv[..dd_pos].contains(&"ForwardAgent=no".to_string()));
    assert!(argv[..dd_pos].contains(&"PermitLocalCommand=no".to_string()));
}

#[test]
fn ssh_config_parser_resolves_includes_and_skips_wildcards_and_injected_tokens() {
    let dir = TempDir::new().unwrap();
    let ssh_dir = dir.path().join(".ssh");
    let conf_d = ssh_dir.join("config.d");
    fs::create_dir_all(&conf_d).unwrap();
    fs::write(
        conf_d.join("work.conf"),
        "Host prod-box *.corp\n  HostName 10.20.30.40\n  User deploy\n  Port 2200\n  IdentityFile ~/.ssh/prod_ed25519\n",
    )
    .unwrap();
    fs::write(
        ssh_dir.join("config"),
        "Include config.d/*.conf\n\nHost *\n  User wildcard\n\nHost -oEvil\n  HostName 1.2.3.4\n\nHost bad-user\n  HostName 1.2.3.5\n  User -oProxyCommand=evil\n\nHost dev-vm\n  HostName 192.168.64.5\n  User ubuntu\n",
    )
    .unwrap();

    let entries = load_ssh_config_entries(dir.path());
    let aliases: Vec<&str> = entries.iter().map(|e| e.alias.as_str()).collect();
    assert_eq!(aliases, vec!["prod-box", "dev-vm"]);
    assert_eq!(entries[0].hostname, "10.20.30.40");
    assert_eq!(entries[0].username.as_deref(), Some("deploy"));
    assert_eq!(entries[0].port, Some(2200));
    assert_eq!(entries[1].hostname, "192.168.64.5");
}

#[test]
fn known_hosts_detects_changed_fingerprint_and_matches_hashed_entries() {
    let dir = TempDir::new().unwrap();
    let app_kh = dir.path().join("app_known_hosts");
    let user_kh = dir.path().join("user_known_hosts");

    let key1 = fingerprint_key_blob("ssh-ed25519", SAMPLE_ED25519_B64).unwrap();
    let key2 = fingerprint_key_blob("ssh-ed25519", ALT_ED25519_B64).unwrap();
    assert_ne!(key1.fingerprint, key2.fingerprint);
    assert!(key1.fingerprint.starts_with("SHA256:"));

    pin_known_host(&app_kh, "127.0.0.1", 2222, &key1).unwrap();
    let found = lookup_known_host(&[&app_kh], "127.0.0.1", 2222).unwrap();
    assert_eq!(found.fingerprint, key1.fingerprint);

    let salt = [7u8; 20];
    let mac = hmac::sign(
        &hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, &salt),
        b"hashed.example.org",
    );
    let hashed_line = format!(
        "|1|{}|{} ssh-ed25519 {}\n",
        STANDARD.encode(salt),
        STANDARD.encode(mac.as_ref()),
        ALT_ED25519_B64
    );
    fs::write(&user_kh, hashed_line).unwrap();
    let found_hashed = lookup_known_host(&[&user_kh], "hashed.example.org", 22).unwrap();
    assert_eq!(found_hashed.fingerprint, key2.fingerprint);
}

#[test]
fn recording_offline_revoke_does_not_claim_the_runner_acknowledged_it() {
    let root = TempDir::new().unwrap();
    let home = root.path().join("home");
    fs::create_dir(&home).unwrap();
    let data = root.path().join("data");
    let catalog = SshHostCatalog::open(&data, &home).unwrap();
    let connect = sample_connect_input("runner.example.test", 22, "SHA256:fixture");
    let endpoint = validate_endpoint_fields(
        &connect.hostname,
        &connect.username,
        connect.port,
        connect.auth_method,
        None,
    )
    .unwrap();
    let (_, host) = catalog
        .upsert_for_connect("owner", &connect, &endpoint, 1)
        .unwrap();
    catalog
        .mutate_for_user("owner", &host.id, None, |record| {
            record.capabilities.computer_use_opt_in = true;
            Ok(())
        })
        .unwrap();
    catalog
        .apply_update(
            "owner",
            &SshHostUpdateInput {
                host_id: host.id.clone(),
                expected_revision: None,
                label: None,
                computer_use_opt_in: Some(false),
            },
            2,
        )
        .unwrap();

    let reloaded = SshHostCatalog::open(&data, &home).unwrap();
    let saved = reloaded.get_for_user("owner", &host.id).unwrap();
    assert!(saved.capabilities.computer_use_opt_in);
    assert!(saved.pending_consent_revoke);
}
