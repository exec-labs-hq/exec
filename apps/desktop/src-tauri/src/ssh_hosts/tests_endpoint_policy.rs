//! Compare probe and live SSH policy using OpenSSH's network-free configuration output.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;

use exec_domain::reliability::ServiceError;
use tempfile::TempDir;

use super::bootstrap_key::StagedHostKey;
use super::endpoint::validate_endpoint_fields;
use super::known_hosts::{fingerprint_key_blob, lookup_known_host, pin_known_host};
use super::ssh_route::SshRoute;
use super::types::SshAuthMethod;

#[tokio::test]
async fn configured_probe_and_live_client_share_one_snapshot_and_proxyjump() {
    let root = TempDir::new().unwrap();
    let ssh_dir = root.path().join(".ssh");
    fs::create_dir(&ssh_dir).unwrap();
    fs::write(
        ssh_dir.join("dev.conf"),
        "Host dev-box\n  HostName 192.0.2.10\n  User deploy\n  Port 2208\n  ProxyJump dev-jump\n  ForwardAgent yes\n  PermitLocalCommand yes\n",
    )
    .unwrap();
    let main_config = ssh_dir.join("config");
    fs::write(
        &main_config,
        "Include dev.conf\nHost dev-jump\n  HostName 192.0.2.11\n  User relay\n  Port 2229\n",
    )
    .unwrap();
    let endpoint = validate_endpoint_fields(
        "preview.example.test",
        "preview",
        22,
        SshAuthMethod::SshConfig,
        Some("dev-box"),
    )
    .unwrap();
    let pin = root.path().join("application known hosts");
    let capture = root.path().join("unverified key capture");
    let route = SshRoute::resolve(endpoint, SshAuthMethod::SshConfig, None, root.path(), &pin)
        .await
        .unwrap();
    assert_eq!(
        (
            &route.endpoint.hostname[..],
            &route.endpoint.username[..],
            route.endpoint.port
        ),
        ("192.0.2.10", "deploy", 2208)
    );

    // A settings edit between probing and opening a connection must not change this route.
    fs::write(
        ssh_dir.join("dev.conf"),
        "Host dev-box\n  HostName 192.0.2.12\n",
    )
    .unwrap();
    let live = dump_config(route.live_args(&pin, &[]).unwrap());
    let probe = dump_config(route.probe_args(&capture).unwrap());
    for (name, value) in [
        ("hostname", "192.0.2.10"),
        ("user", "deploy"),
        ("port", "2208"),
        ("proxyjump", "dev-jump"),
        ("forwardagent", "no"),
        ("permitlocalcommand", "no"),
    ] {
        assert_eq!(field(&live, name), value);
        assert_eq!(field(&probe, name), value);
    }
    assert_eq!(field(&live, "stricthostkeychecking"), "true");
    assert_eq!(field(&probe, "stricthostkeychecking"), "accept-new");
    assert_eq!(field(&live, "userknownhostsfile"), pin.to_str().unwrap());
    assert_eq!(
        field(&probe, "userknownhostsfile"),
        capture.to_str().unwrap()
    );
    assert_eq!(field(&probe, "pubkeyauthentication"), "false");
}

#[test]
fn staged_rotation_keeps_the_previous_pin_when_catalog_commit_fails() {
    let root = TempDir::new().unwrap();
    let permanent = root.path().join("known_hosts");
    let endpoint =
        validate_endpoint_fields("runner.test", "deploy", 2222, SshAuthMethod::Agent, None)
            .unwrap();
    let original = fingerprint_key_blob("ssh-ed25519", "YQ==").unwrap();
    let replacement = fingerprint_key_blob("ssh-ed25519", "Yg==").unwrap();
    pin_known_host(&permanent, &endpoint.hostname, endpoint.port, &original).unwrap();
    let staged = StagedHostKey::new(&endpoint, &replacement).unwrap();
    let staging_dir = staged.path().parent().unwrap();
    assert_ne!(staging_dir, Path::new("/tmp"));
    assert_eq!(
        fs::metadata(staging_dir).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        read_pin(&permanent, &endpoint.hostname),
        original.fingerprint
    );
    assert_eq!(
        read_pin(staged.path(), &endpoint.hostname),
        replacement.fingerprint
    );
    let error = staged
        .commit(&permanent, || Err(ServiceError::internal()))
        .unwrap_err();
    assert_eq!(error.code, ServiceError::internal().code);
    assert_eq!(
        read_pin(&permanent, &endpoint.hostname),
        original.fingerprint
    );
    staged.commit(&permanent, || Ok(())).unwrap();
    assert_eq!(
        read_pin(&permanent, &endpoint.hostname),
        replacement.fingerprint
    );
}

fn read_pin(path: &Path, hostname: &str) -> String {
    lookup_known_host(&[path], hostname, 2222)
        .unwrap()
        .fingerprint
}

fn dump_config(args: Vec<String>) -> String {
    let output = Command::new("/usr/bin/ssh")
        .arg("-G")
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

fn field<'a>(config: &'a str, key: &str) -> &'a str {
    config
        .lines()
        .filter_map(|line| line.split_once(' '))
        .find_map(|(found, value)| (found == key).then_some(value))
        .unwrap()
}
