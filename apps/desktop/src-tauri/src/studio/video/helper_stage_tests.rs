use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
use std::fs;
use std::path::Path;

use super::super::helper_call::StagedAsset;
use super::super::helper_call_tests::fixture::TempDir;
use super::{stage_capture_page, CapturePageSpec, JobDirGuard};

#[test]
fn capture_keeps_verified_font_bytes_and_refuses_a_replacement() {
    let tmp = TempDir::create("font-integrity");
    let mut font = [0_u8; 48];
    font[..4].copy_from_slice(b"wOF2");
    let hash: String = digest(&SHA1_FOR_LEGACY_USE_ONLY, &font)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let source = tmp.0.join(format!("{hash}.woff2"));
    fs::write(&source, font).unwrap();
    let spec = CapturePageSpec {
        html: "<html></html>".into(),
        width: 640,
        height: 360,
        fps: 30,
        assets: vec![StagedAsset {
            key: "assets/font.woff2".into(),
            path: source.clone(),
        }],
        vendor_dir_override: None,
        needs_motion3d: false,
    };
    let first = JobDirGuard::create(&tmp.0, "font-first").unwrap();
    let staged = stage_capture_page(&first, &spec).unwrap();
    let copy = Path::new(staged.assets["assets/font.woff2"].as_str().unwrap());
    assert!(copy.starts_with(&staged.canon_job_dir));
    let mut unexpected = font;
    unexpected[47] = 1;
    fs::write(&source, unexpected).unwrap();
    assert_eq!(fs::read(copy).unwrap(), font);
    let second = JobDirGuard::create(&tmp.0, "font-replacement").unwrap();
    assert!(stage_capture_page(&second, &spec).is_err());
}
