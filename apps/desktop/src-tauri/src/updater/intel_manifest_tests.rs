//! Unit tests verifying Intel (`darwin-x86_64`) update manifests and cross-arch signature binding.

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use serde_json::json;

use super::manifest::{verify_manifest_bytes, ManifestError, VerifiedManifestOutcome};

#[test]
fn intel_x86_64_manifest_verifies_and_rejects_cross_arch_signatures() {
    let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
    let pair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
    let pub_b64 = STANDARD.encode(pair.public_key().as_ref());

    let sha_arm = "a".repeat(64);
    let sha_x64 = "b".repeat(64);
    let url_arm =
        "https://github.com/exec-labs-hq/exec/releases/download/v0.2.0/Exec_0.2.0_aarch64.app.zip";
    let url_x64 =
        "https://github.com/exec-labs-hq/exec/releases/download/v0.2.0/Exec_0.2.0_x86_64.app.zip";

    let sig_arm = STANDARD.encode(
        pair.sign(format!("exec-update-v1\n0.2.0\ndarwin-aarch64\n{sha_arm}\n4096").as_bytes())
            .as_ref(),
    );
    let sig_x64 = STANDARD.encode(
        pair.sign(format!("exec-update-v1\n0.2.0\ndarwin-x86_64\n{sha_x64}\n8192").as_bytes())
            .as_ref(),
    );

    let dual_manifest = serde_json::to_vec(&json!({
        "schemaVersion": 1,
        "version": "0.2.0",
        "pubDate": "2026-12-13T00:00:00Z",
        "notes": "Intel + Apple Silicon release.",
        "platforms": {
            "darwin-aarch64": { "url": url_arm, "sha256": sha_arm, "size": 4096, "signature": sig_arm },
            "darwin-x86_64": { "url": url_x64, "sha256": sha_x64, "size": 8192, "signature": sig_x64 }
        }
    }))
    .unwrap();

    // Intel host selects darwin-x86_64 and verifies its Ed25519 signature.
    let intel_res =
        verify_manifest_bytes(&dual_manifest, "0.1.0", "darwin-x86_64", &pub_b64, false);
    assert!(matches!(
        &intel_res,
        Ok(VerifiedManifestOutcome::Available(u))
            if u.version == "0.2.0" && u.url.as_str() == url_x64 && u.size == 8192
    ));

    // Cross-arch replay (arm64 signature pasted into darwin-x86_64 entry) must be rejected.
    let swapped = serde_json::to_vec(&json!({
        "schemaVersion": 1,
        "version": "0.2.0",
        "pubDate": "2026-12-13T00:00:00Z",
        "notes": "Intel + Apple Silicon release.",
        "platforms": {
            "darwin-x86_64": { "url": url_arm, "sha256": sha_arm, "size": 4096, "signature": sig_arm }
        }
    }))
    .unwrap();
    assert_eq!(
        verify_manifest_bytes(&swapped, "0.1.0", "darwin-x86_64", &pub_b64, false),
        Err(ManifestError::BadSignature)
    );
}
