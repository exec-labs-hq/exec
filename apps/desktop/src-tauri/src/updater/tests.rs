//! Unit and local loopback HTTP tests for manifest verification, installability, and swap.

use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::bundle_swap::swap_bundle_with_rollback;
use super::installability::{
    classify_bundle_path, parse_codesign_display, verify_codesign_continuity, CodesignIdentity,
};
use super::installer::{
    build_http_client, download_and_verify_archive, InstallCancel, InstallStepError,
};
use super::manifest::{
    validate_update_url, validate_update_url_with_policy, verify_manifest_bytes, ManifestError,
    Semver, UpdateFeedConfig, VerifiedManifestOutcome, MAX_UPDATE_ARCHIVE_BYTES,
};
use super::{AppUpdatePhase, InstallBlockReason, UpdateCoordinator};

fn gen_keypair() -> (Ed25519KeyPair, String) {
    let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
    let pair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
    let pub_b64 = STANDARD.encode(pair.public_key().as_ref());
    (pair, pub_b64)
}

fn hex_sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn signed_manifest(pair: &Ed25519KeyPair, ver: &str, url: &str, sha: &str, size: u64) -> Vec<u8> {
    let msg = format!("exec-update-v1\n{ver}\ndarwin-aarch64\n{sha}\n{size}");
    let sig = STANDARD.encode(pair.sign(msg.as_bytes()).as_ref());
    serde_json::to_vec(&json!({
        "schemaVersion": 1, "version": ver, "pubDate": "2026-12-02T00:00:00Z", "notes": "Fixes.",
        "platforms": { "darwin-aarch64": { "url": url, "sha256": sha, "size": size, "signature": sig } }
    }))
    .unwrap()
}

async fn spawn_http(status: &'static str, body: Vec<u8>) -> reqwest::Url {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        if let Ok((mut s, _)) = listener.accept().await {
            let mut buf = [0u8; 512];
            let _ = s.read(&mut buf).await;
            let hdr = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = s.write_all(hdr.as_bytes()).await;
            let _ = s.write_all(&body).await;
            let _ = s.shutdown().await;
        }
    });
    reqwest::Url::parse(&format!("http://127.0.0.1:{port}/artifact")).unwrap()
}

fn verify(bytes: &[u8], cur: &str, key: &str) -> Result<VerifiedManifestOutcome, ManifestError> {
    verify_manifest_bytes(bytes, cur, "darwin-aarch64", key, false)
}

#[test]
fn semver_and_ed25519_manifest_handle_upgrade_uptodate_prerelease_and_tampering() {
    assert!(Semver::parse("v0.2.0").is_none() && Semver::parse("01.2.0").is_none());
    let (pair_a, pub_a) = gen_keypair();
    let (_, pub_b) = gen_keypair();
    let sha = "a".repeat(64);
    let url = "https://releases.exec.so/desktop/v0.2.0/Exec.app.zip";
    let valid = signed_manifest(&pair_a, "0.2.0", url, &sha, 4096);

    assert!(
        matches!(&verify(&valid, "0.1.0", &pub_a), Ok(VerifiedManifestOutcome::Available(u)) if u.version == "0.2.0")
    );
    assert_eq!(
        verify(&valid, "0.2.0", &pub_a),
        Ok(VerifiedManifestOutcome::UpToDate)
    );
    assert_eq!(
        verify(&valid, "0.3.0", &pub_a),
        Ok(VerifiedManifestOutcome::UpToDate)
    );
    let pre = signed_manifest(&pair_a, "0.2.0-rc.1", url, &sha, 4096);
    assert_eq!(
        verify(&pre, "0.1.0", &pub_a),
        Ok(VerifiedManifestOutcome::UpToDate)
    );
    assert_eq!(
        verify(&valid, "0.1.0", &pub_b),
        Err(ManifestError::BadSignature)
    );

    let mut tampered: serde_json::Value = serde_json::from_slice(&valid).unwrap();
    tampered["platforms"]["darwin-aarch64"]["size"] = json!(8192);
    assert_eq!(
        verify(&serde_json::to_vec(&tampered).unwrap(), "0.1.0", &pub_a),
        Err(ManifestError::BadSignature)
    );

    let big = signed_manifest(&pair_a, "0.2.0", url, &sha, MAX_UPDATE_ARCHIVE_BYTES + 1);
    assert_eq!(
        verify(&big, "0.1.0", &pub_a),
        Err(ManifestError::InvalidSize)
    );
}

#[test]
fn url_policy_refuses_non_https_credentials_and_non_loopback_http() {
    assert!(validate_update_url("https://releases.exec.so/desktop/latest.json").is_ok());
    assert_eq!(
        validate_update_url("http://releases.exec.so/latest.json"),
        Err(ManifestError::InvalidUrl)
    );
    assert_eq!(
        validate_update_url("https://tok@releases.exec.so/latest.json"),
        Err(ManifestError::InvalidUrl)
    );
    assert_eq!(
        validate_update_url_with_policy("http://127.0.0.1:9000/latest.json", false),
        Err(ManifestError::InvalidUrl)
    );
    assert!(validate_update_url_with_policy("http://127.0.0.1:9000/latest.json", true).is_ok());
    assert!(validate_update_url_with_policy("http://localhost:9000/latest.json", true).is_ok());
}

#[test]
fn classify_bundle_path_covers_all_install_locations() {
    let check = |p: &str, w: bool| classify_bundle_path(Path::new(p), w);
    let pb = |p: &str| Some(PathBuf::from(p));
    assert_eq!(
        check("/Users/dev/target/debug/app-native", true),
        (false, Some(InstallBlockReason::NotAppBundle), None)
    );
    assert_eq!(
        check("/Volumes/Exec/Exec.app/Contents/MacOS/Exec", false),
        (
            false,
            Some(InstallBlockReason::MountedDmg),
            pb("/Volumes/Exec/Exec.app")
        )
    );
    let trans = "/private/var/folders/x/AppTranslocation/1/d/Exec.app";
    assert_eq!(
        check(&format!("{trans}/Contents/MacOS/Exec"), false),
        (false, Some(InstallBlockReason::Translocated), pb(trans))
    );
    assert_eq!(
        check("/Applications/Exec.app/Contents/MacOS/Exec", false),
        (
            false,
            Some(InstallBlockReason::ReadOnlyLocation),
            pb("/Applications/Exec.app")
        )
    );
    assert_eq!(
        check("/Applications/Exec.app/Contents/MacOS/Exec", true),
        (true, None, pb("/Applications/Exec.app"))
    );
}

#[tokio::test]
async fn coordinator_loopback_check_and_streaming_download_enforce_digests_and_privacy() {
    let (pair, pub_b64) = gen_keypair();
    let payload = b"verified-zip-archive-bytes".to_vec();
    let sha = hex_sha256(&payload);
    let archive_url = spawn_http("200 OK", payload.clone()).await;
    let body = signed_manifest(
        &pair,
        "0.2.0",
        archive_url.as_str(),
        &sha,
        payload.len() as u64,
    );
    let manifest_url = spawn_http("200 OK", body).await;
    let bad_url = spawn_http("200 OK", b"{not-json".to_vec()).await;

    let coord = UpdateCoordinator::new("0.1.0".into());
    let unconf = coord
        .run_check::<tauri::Wry>(None, Ok(None), Some("darwin-aarch64"), true)
        .await;
    assert_eq!(unconf.phase, AppUpdatePhase::Unconfigured);

    let feed = UpdateFeedConfig {
        manifest_url,
        public_key_b64: pub_b64.clone(),
    };
    let avail = coord
        .run_check::<tauri::Wry>(None, Ok(Some(feed)), Some("darwin-aarch64"), true)
        .await;
    assert_eq!(avail.phase, AppUpdatePhase::Available);
    assert_eq!(avail.available.as_ref().unwrap().version, "0.2.0");

    let bad_feed = UpdateFeedConfig {
        manifest_url: bad_url.clone(),
        public_key_b64: pub_b64,
    };
    let lines = std::thread::spawn(move || {
        exec_runtime_logging::capture_json_lines("test", || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            rt.block_on(async {
                let snap = coord
                    .run_check::<tauri::Wry>(None, Ok(Some(bad_feed)), Some("darwin-aarch64"), true)
                    .await;
                assert!(snap.failure.is_some());
            });
        })
    })
    .join()
    .unwrap();
    assert!(!serde_json::to_string(&lines)
        .unwrap()
        .contains(bad_url.as_str()));
    let dir = tempfile::tempdir().unwrap();
    let client = build_http_client(true).unwrap();
    let cancel = InstallCancel::default();
    let len = payload.len() as u64;
    let ok_dest = dir.path().join("ok.zip");
    download_and_verify_archive(&client, &archive_url, len, &sha, &ok_dest, &cancel, |_| {})
        .await
        .unwrap();
    assert_eq!(std::fs::read(&ok_dest).unwrap(), payload);

    let bad_bytes = spawn_http("200 OK", b"tampered-zip-archive-bytes".to_vec()).await;
    let bad_dest = dir.path().join("bad.zip");
    let res =
        download_and_verify_archive(&client, &bad_bytes, len, &sha, &bad_dest, &cancel, |_| {})
            .await;
    assert_eq!(
        res,
        Err(InstallStepError::VerificationFailed("sha256_mismatch"))
    );

    let short = spawn_http("200 OK", b"short".to_vec()).await;
    let short_dest = dir.path().join("s.zip");
    let sres =
        download_and_verify_archive(&client, &short, len, &sha, &short_dest, &cancel, |_| {}).await;
    assert!(matches!(sres, Err(InstallStepError::VerificationFailed(_))));
}

#[test]
fn swap_bundle_with_rollback_and_codesign_continuity_preserve_safety() {
    let dir = tempfile::tempdir().unwrap();
    let (target, staged) = (dir.path().join("Exec.app"), dir.path().join("Staged.app"));
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(target.join("version.txt"), "0.1.0").unwrap();
    std::fs::create_dir_all(&staged).unwrap();
    std::fs::write(staged.join("version.txt"), "0.2.0").unwrap();

    swap_bundle_with_rollback(&target, &staged).unwrap();
    assert_eq!(
        std::fs::read_to_string(target.join("version.txt")).unwrap(),
        "0.2.0"
    );
    assert!(!staged.exists());
    assert!(swap_bundle_with_rollback(&target, &dir.path().join("Missing.app")).is_err());
    assert_eq!(
        std::fs::read_to_string(target.join("version.txt")).unwrap(),
        "0.2.0"
    );

    let curr = parse_codesign_display("Identifier=com.exec.app\nTeamIdentifier=TEAM123456\n");
    let same = CodesignIdentity {
        identifier: Some("com.exec.app".into()),
        team_identifier: Some("TEAM123456".into()),
    };
    let wrong = CodesignIdentity {
        identifier: Some("com.exec.app".into()),
        team_identifier: Some("OTHER99999".into()),
    };
    assert!(verify_codesign_continuity(Some(&curr), &same).is_ok());
    assert_eq!(
        verify_codesign_continuity(Some(&curr), &wrong),
        Err("team_identifier_mismatch")
    );
}
