//! Cryptographic verification, atomic staging, symlink defense, and CSP tests for `motion3d-v1`.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use super::super::motion3d_store::{current_dir, sweep_staging};
use super::{
    parse_and_verify_manifest_with, read_verified_from_dir, read_verified_runtime_file,
    stage_from_local_dir, MOTION3D_ABI, RELEASE_PUBKEY,
};
use crate::studio::video::helper_stage::inject_execmedia_csp;

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let dir =
            std::env::temp_dir().join(format!("exec-m3d-comp-{label}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("temp dir");
        Self(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn built_component_dir() -> PathBuf {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../.cache/motion3d-component/motion3d-v1");
    assert!(
        dir.join("manifest.json").is_file(),
        "expected built motion3d-v1 component at {}",
        dir.display()
    );
    dir
}

fn copy_component_tree(src: &Path, dst: &Path) {
    fs::create_dir_all(dst).expect("dst dir");
    for entry in fs::read_dir(src).expect("read src") {
        let entry = entry.expect("dir entry");
        fs::copy(entry.path(), dst.join(entry.file_name())).expect("copy component file");
    }
}

#[test]
fn verifies_ed25519_manifest_stages_atomically_and_serves_offline() {
    let tmp = TempDir::new("stage-offline");
    let src_copy = tmp.0.join("feed");
    copy_component_tree(&built_component_dir(), &src_copy);

    let (mime, glb) = read_verified_from_dir(&src_copy, "product-orbit.glb").expect("verified glb");
    assert_eq!(mime, "model/gltf-binary");
    assert_eq!(&glb[..4], b"glTF");

    let app_data = tmp.0.join("app-data");
    let staged = stage_from_local_dir(&app_data, &src_copy, Instant::now()).expect("atomic stage");
    assert_eq!(current_dir(&app_data), Some(staged.clone()));
    let name = staged.file_name().unwrap().to_string_lossy().into_owned();
    assert!(
        name.starts_with(&format!("{MOTION3D_ABI}-")) && name.len() == MOTION3D_ABI.len() + 17,
        "digest-keyed dir, got {name}"
    );

    // Delete original feed to prove warm offline verification from app_data cache alone.
    fs::remove_dir_all(&src_copy).expect("remove feed");
    let (js_mime, runtime_js) = read_verified_runtime_file(&app_data, "motion3d-runtime.iife.js")
        .expect("offline runtime read");
    assert_eq!(js_mime, "text/javascript");
    assert!(runtime_js.len() > 100_000);
}

#[test]
fn rejects_tampered_ed25519_signature_and_sha256_mismatch_without_staging_leaks() {
    let tmp = TempDir::new("tamper");
    let bad_sig_dir = tmp.0.join("bad-sig");
    copy_component_tree(&built_component_dir(), &bad_sig_dir);
    let manifest_path = bad_sig_dir.join("manifest.json");
    let raw = fs::read_to_string(&manifest_path).expect("read manifest");
    let flipped = if raw.contains("\"signature\": \"0") {
        raw.replacen("\"signature\": \"0", "\"signature\": \"f", 1)
    } else {
        raw.replacen("\"signature\": \"", "\"signature\": \"0", 1)
    };
    // Keep exact 128-hex length while flipping the first nibble.
    let mut parsed: serde_json::Value = serde_json::from_str(&raw).expect("json");
    let orig_sig = parsed["signature"].as_str().expect("sig").to_owned();
    let replacement = if orig_sig.starts_with('0') { "f" } else { "0" };
    parsed["signature"] = serde_json::Value::String(format!("{replacement}{}", &orig_sig[1..]));
    drop(flipped);
    fs::write(
        &manifest_path,
        serde_json::to_vec(&parsed).expect("serialize"),
    )
    .expect("write bad sig");

    let app_data = tmp.0.join("app-data");
    assert!(stage_from_local_dir(&app_data, &bad_sig_dir, Instant::now()).is_err());

    let bad_sha_dir = tmp.0.join("bad-sha");
    copy_component_tree(&built_component_dir(), &bad_sha_dir);
    let bridge_path = bad_sha_dir.join("motion3d-host-bridge.js");
    let mut bytes = fs::read(&bridge_path).expect("bridge");
    bytes[0] ^= 0x01;
    fs::write(&bridge_path, bytes).expect("corrupt bridge");
    assert!(stage_from_local_dir(&app_data, &bad_sha_dir, Instant::now()).is_err());

    let parent = app_data.join("components/motion3d");
    if parent.is_dir() {
        let entries: Vec<_> = fs::read_dir(&parent).expect("dir").collect();
        assert!(
            entries.is_empty(),
            "expected zero leftover staging dirs, got {entries:?}"
        );
    }
}

#[cfg(unix)]
#[test]
fn rejects_symlinked_payload_inside_component_bundle() {
    let tmp = TempDir::new("symlink");
    let sym_dir = tmp.0.join("sym-bundle");
    copy_component_tree(&built_component_dir(), &sym_dir);
    let outside = tmp.0.join("outside.js");
    fs::write(
        &outside,
        fs::read(sym_dir.join("motion3d-host-bridge.js")).expect("read"),
    )
    .expect("write");
    fs::remove_file(sym_dir.join("motion3d-host-bridge.js")).expect("rm");
    std::os::unix::fs::symlink(&outside, sym_dir.join("motion3d-host-bridge.js")).expect("symlink");

    assert!(read_verified_from_dir(&sym_dir, "motion3d-host-bridge.js").is_err());
}

#[test]
fn csp_relaxes_only_for_the_explicit_needs_motion3d_flag_never_for_page_text() {
    let spoof = "<!DOCTYPE html><html><head></head><body><script type=\"application/json\" id=\"exec-motion3d-spec\">{}</script></body></html>";
    let csp_2d = inject_execmedia_csp(spoof, false);
    assert!(csp_2d.contains("connect-src 'none';") && csp_2d.contains("frame-src 'none';"));

    let csp_3d = inject_execmedia_csp(
        "<!DOCTYPE html><html><head></head><body></body></html>",
        true,
    );
    assert!(csp_3d.contains("connect-src 'self' execmedia:;"));
    assert!(csp_3d.contains("frame-src 'self' execmedia:;"));
    assert!(csp_3d.contains("worker-src 'none';"));
}

#[test]
fn release_verifier_rejects_dev_signed_manifests_but_debug_verifier_accepts_them() {
    let raw = fs::read(built_component_dir().join("manifest.json")).expect("dev-signed manifest");
    assert!(
        parse_and_verify_manifest_with(&raw, &[&RELEASE_PUBKEY]).is_err(),
        "release key must not trust the dev key"
    );
    assert!(
        parse_and_verify_manifest_with(&raw, &super::trusted_keys()).is_ok(),
        "debug and test builds trust the dev key"
    );
}

#[cfg(unix)]
#[test]
fn published_files_are_read_only_and_sweeps_remove_stale_staging_dirs() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = TempDir::new("perms");
    let app_data = tmp.0.join("app-data");
    let staged =
        stage_from_local_dir(&app_data, &built_component_dir(), Instant::now()).expect("stage");
    for entry in fs::read_dir(&staged).unwrap() {
        let mode = entry.unwrap().metadata().unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o444);
    }
    let parent = app_data.join("components/motion3d");
    let stale = parent.join(".staging-crashed");
    fs::create_dir_all(&stale).unwrap();
    sweep_staging(&parent, std::time::Duration::from_secs(3600));
    assert!(stale.exists(), "fresh staging dirs are kept");
    sweep_staging(&parent, std::time::Duration::ZERO);
    assert!(!stale.exists(), "stale staging dirs are swept");
}

#[test]
fn scheme_reads_hash_only_the_requested_file_and_a_corrupt_bundle_self_heals() {
    let tmp = TempDir::new("heal");
    let app_data = tmp.0.join("app-data");
    let staged =
        stage_from_local_dir(&app_data, &built_component_dir(), Instant::now()).expect("stage");
    let rewrite = |name: &str| {
        let path = staged.join(name);
        fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o644)).unwrap();
        let mut bytes = fs::read(&path).unwrap();
        bytes[0] ^= 0x01;
        fs::write(&path, bytes).unwrap();
    };
    read_verified_runtime_file(&app_data, "motion3d-realm.html").expect("warm read");
    rewrite("presets.json");
    read_verified_runtime_file(&app_data, "motion3d-realm.html")
        .expect("other corrupt files are not re-hashed");
    rewrite("motion3d-realm.html");
    let (_, healed) = read_verified_runtime_file(&app_data, "motion3d-realm.html")
        .expect("corrupt bundle re-stages once");
    assert_eq!(
        healed,
        fs::read(built_component_dir().join("motion3d-realm.html")).unwrap()
    );
}

#[test]
fn publish_adopts_a_concurrently_published_identical_bundle_and_replaces_a_corrupt_one() {
    let tmp = TempDir::new("race");
    let app_data = tmp.0.join("app-data");
    let first =
        stage_from_local_dir(&app_data, &built_component_dir(), Instant::now()).expect("first");
    let second = stage_from_local_dir(&app_data, &built_component_dir(), Instant::now())
        .expect("second adopts");
    assert_eq!(first, second);
    fs::set_permissions(
        second.join("presets.json"),
        std::os::unix::fs::PermissionsExt::from_mode(0o644),
    )
    .unwrap();
    fs::write(second.join("presets.json"), b"corrupt").unwrap();
    let third = stage_from_local_dir(&app_data, &built_component_dir(), Instant::now())
        .expect("replaces corrupt");
    assert_eq!(first, third);
    assert!(read_verified_from_dir(&third, "presets.json").is_ok());
}
