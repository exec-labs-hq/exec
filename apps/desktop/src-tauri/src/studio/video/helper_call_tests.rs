//! Fail-before-fix unit tests for `studio::video::helper_call` (`check` + `capture`, staging, RAII cleanup, 1-in-flight `busy`).

#[path = "helper_call_test_fixture.rs"]
pub(super) mod fixture;

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use fixture::{write_fake_exec_media, NoopKeepAwake, SpyDeriveRunner, TempDir, TINY_PNG_B64};

use super::contact_sheet::MAX_CONTACT_SHEET_JPEG_BYTES;
use super::derive::queue::DeriveJob;
use super::derive::store::DeriveRecipe;
use super::derive::LazyDeriveWorker;
use super::helper::HelperConfig;
use super::helper_call::{
    run_capture_jobs, run_motion_check_job, CaptureJobItem, CapturePageSpec, HeavyJobScope,
    StagedAsset, BUSY_RENDER_MESSAGE, MAX_CHECK_FINDINGS,
};
use super::job::registry::JobRegistry;
use super::video_tmp_root;

#[tokio::test]
async fn stages_page_and_vendor_js_runs_check_and_capture_caps_50_findings_and_cleans_up_job_dir() {
    let tmp = TempDir::create("motion-check");
    let (app_data, blobs) = (tmp.0.join("app-data"), tmp.0.join("blobs"));
    fs::create_dir_all(&app_data).unwrap();
    fs::create_dir_all(&blobs).unwrap();

    let hero_hash = "1111111111111111111111111111111111111111";
    let hero_file = blobs.join(format!("{hero_hash}.png"));
    fs::write(
        &hero_file,
        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, TINY_PNG_B64).unwrap(),
    )
    .unwrap();

    let log_path = tmp.0.join("invocations.ndjson");
    let config = HelperConfig::new(write_fake_exec_media(&tmp.0, &log_path), app_data.clone());
    let registry = JobRegistry::new(Arc::new(NoopKeepAwake));
    let derive_ran = Arc::new(AtomicBool::new(false));
    let derive = LazyDeriveWorker::new(
        Arc::new(SpyDeriveRunner {
            started: derive_ran.clone(),
        }),
        Arc::new(|_| {}),
    );

    let spec = CapturePageSpec {
        html: r#"<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'self' exec-studio:; style-src 'unsafe-inline' 'self' exec-studio:; img-src 'self' exec-studio:; media-src 'self' exec-studio:; font-src 'self' exec-studio:"></head><body><div id="root"></div></body></html>"#.into(),
        width: 1920,
        height: 1080,
        fps: 30,
        assets: vec![
            StagedAsset { key: format!("assets/{hero_hash}.png"), path: hero_file.clone() },
            StagedAsset { key: hero_hash.into(), path: hero_file },
        ],
        vendor_dir_override: None,
        needs_motion3d: false,
    };

    let progress = [0.0, 0.33, 0.66, 0.99];
    let times_s = [0.0, 0.99, 1.98, 2.97];
    let labels: Vec<String> = times_s
        .iter()
        .zip(progress.iter())
        .map(|(s, p)| format!("{s:.2}s ({:.0}%)", p * 100.0))
        .collect();

    let outcome = run_motion_check_job(
        &config,
        &registry,
        Some(&derive),
        "mc-job-1",
        HeavyJobScope::UNSCOPED,
        spec,
        &progress,
        &times_s,
        &labels,
    )
    .await
    .expect("motion check job succeeds");

    assert_eq!(outcome.findings.len(), MAX_CHECK_FINDINGS);
    assert_eq!(outcome.findings[0].code, "text_overflow");
    assert_eq!((outcome.sheet.columns, outcome.sheet.rows), (2, 2));
    assert!(outcome.sheet.jpeg_bytes.starts_with(&[0xFF, 0xD8]));
    assert!(outcome.sheet.jpeg_bytes.len() <= MAX_CONTACT_SHEET_JPEG_BYTES);

    assert!(
        registry.status("mc-job-1").is_none(),
        "ephemeral motion check must not pollute export history"
    );
    assert!(!registry.has_active_heavy());
    assert!(!video_tmp_root(&app_data).join("mc-job-1").exists());

    derive.enqueue(DeriveJob {
        project_id: "cp_1".into(),
        derived_root: tmp.0.join("derived"),
        source_path: tmp.0.join("src.mp4"),
        hash: hero_hash.into(),
        recipe: DeriveRecipe::PosterV1,
        cap_bytes: 64 * 1024 * 1024,
        referenced_hashes: Default::default(),
        live_hashes: None,
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(derive_ran.load(Ordering::SeqCst));
    derive.shutdown();

    let lines: Vec<serde_json::Value> = fs::read_to_string(&log_path)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["mode"], "check");
    assert_eq!(lines[0]["job_mode"], 0o700);
    assert_eq!(lines[0]["page_mode"], 0o700);
    assert_eq!(lines[0]["has_execmedia_csp"], true);
    assert_eq!(lines[1]["mode"], "capture");
}

#[tokio::test]
async fn enforces_single_heavy_job_slot_with_exact_busy_copy_and_cleans_up_on_cancel_and_supports_overlay(
) {
    let tmp = TempDir::create("busy-cancel");
    let app_data = tmp.0.join("app-data");
    fs::create_dir_all(&app_data).unwrap();
    let config = HelperConfig::new(
        write_fake_exec_media(&tmp.0, &tmp.0.join("inv2.ndjson")),
        app_data.clone(),
    );
    let registry = JobRegistry::new(Arc::new(NoopKeepAwake));

    let held = registry.start_heavy("active-export").unwrap();
    let page = CapturePageSpec {
        html: "<!DOCTYPE html><html><body></body></html>".into(),
        width: 1280,
        height: 720,
        fps: 30,
        assets: vec![],
        vendor_dir_override: None,
        needs_motion3d: false,
    };
    let err = run_motion_check_job(
        &config,
        &registry,
        None,
        "mc-busy",
        HeavyJobScope::UNSCOPED,
        page.clone(),
        &[0.0],
        &[0.0],
        &["0.0s".into()],
    )
    .await
    .unwrap_err();
    assert_eq!(
        (err.code.as_str(), err.message.as_str()),
        ("busy", BUSY_RENDER_MESSAGE)
    );
    drop(held);

    let (reg_c, cfg_c) = (registry.clone(), config.clone());
    let slow_page = CapturePageSpec {
        html: "<!DOCTYPE html><html><body>SLOW_WAIT_FOR_CANCEL</body></html>".into(),
        ..page.clone()
    };
    let handle = tokio::spawn(async move {
        run_motion_check_job(
            &cfg_c,
            &reg_c,
            None,
            "mc-cancel",
            HeavyJobScope::UNSCOPED,
            slow_page,
            &[0.0],
            &[0.0],
            &["0.0s".into()],
        )
        .await
    });
    for _ in 0..50 {
        if registry.has_active_heavy() && video_tmp_root(&app_data).join("mc-cancel").exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    registry.cancel("mc-cancel").unwrap();
    let cancel_res = tokio::time::timeout(Duration::from_secs(2), handle)
        .await
        .unwrap()
        .unwrap();
    assert!(cancel_res.is_err());
    assert!(!registry.has_active_heavy());
    assert!(!video_tmp_root(&app_data).join("mc-cancel").exists());

    let ov_out = tmp.0.join("overlays").join("ov0.mov");
    let output = run_capture_jobs(
        &config,
        &registry,
        None,
        "cap-ov-1",
        HeavyJobScope::UNSCOPED,
        page,
        vec![CaptureJobItem::Overlay {
            start_f: 0,
            end_f: 90,
            opaque: false,
            out_path: ov_out.clone(),
            force_pro_res: None,
        }],
    )
    .await
    .unwrap();
    let overlays = output.overlays;
    assert_eq!(
        (overlays.len(), overlays[0].codec.as_str()),
        (1, "hevcAlpha")
    );
    assert!(ov_out.is_file());
}

#[tokio::test]
async fn captured_frames_can_be_read_by_the_caller_and_are_removed_with_the_workspace() {
    let tmp = TempDir::create("frames-readable");
    let app_data = tmp.0.join("app-data");
    fs::create_dir_all(&app_data).unwrap();
    let config = HelperConfig::new(
        write_fake_exec_media(&tmp.0, &tmp.0.join("inv.ndjson")),
        app_data.clone(),
    );
    let registry = JobRegistry::new(Arc::new(NoopKeepAwake));
    let page = CapturePageSpec {
        html: "<!DOCTYPE html><html><body></body></html>".into(),
        width: 1280,
        height: 720,
        fps: 30,
        assets: vec![],
        vendor_dir_override: None,
        needs_motion3d: false,
    };

    let output = run_capture_jobs(
        &config,
        &registry,
        None,
        "frames-1",
        HeavyJobScope::UNSCOPED,
        page,
        vec![CaptureJobItem::Frames {
            times: vec![0.0, 1.0],
            out_dir_rel: "frames".to_owned(),
            max_width: Some(640),
        }],
    )
    .await
    .expect("capture succeeds");

    assert_eq!(output.frames.len(), 2);
    for frame in &output.frames {
        assert!(
            fs::metadata(frame).is_ok_and(|m| m.len() > 0),
            "{frame:?} must exist for the caller"
        );
    }
    let workspace = video_tmp_root(&app_data).join("frames-1");
    assert!(workspace.exists());
    drop(output);
    assert!(
        !workspace.exists(),
        "the workspace goes away once the caller is done"
    );
}
