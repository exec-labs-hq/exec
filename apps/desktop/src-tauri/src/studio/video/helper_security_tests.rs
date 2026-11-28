//! Unit tests for F9 strict CSP injection, F20.2 light helper semaphore, and F20.3 ephemeral check/look scoping.
use super::helper_call_tests::fixture;
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use exec_domain::operation::process::ChildProcessRegistry;
use fixture::{write_fake_exec_media, NoopKeepAwake, TempDir};
use serde_json::json;
use tokio::sync::Semaphore;

use super::helper::{run_helper, HelperConfig, HelperError, HelperMode, LIGHT_HELPER_CONCURRENCY};
use super::helper_call::{
    run_capture_jobs, run_motion_check_job, CaptureJobItem, CapturePageSpec, HeavyJobScope,
};
use super::helper_stage::inject_execmedia_csp;
use super::job::cancel::CancelToken;
use super::job::registry::{ExportOutputInfo, JobRegistry, MAX_HISTORY};
use super::job::state::JobState;

#[test]
fn inject_execmedia_csp_strips_existing_csp_and_never_short_circuits_on_execmedia_text() {
    let smuggled =
        "<!DOCTYPE html><html><head><title>x</title></head><body><!-- execmedia: --></body></html>";
    let out_smuggled = inject_execmedia_csp(smuggled, false);
    for dir in [
        "worker-src 'none'",
        "frame-src 'none'",
        "child-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
    ] {
        assert!(out_smuggled.contains(dir));
    }
    let preexisting = concat!(
        "<!DOCTYPE html><html><HEAD lang=\"en\">",
        "<meta charset=\"utf-8\">",
        "<META HTTP-EQUIV='content-security-policy' content=\"default-src *; script-src 'unsafe-eval' exec-studio: https://evil.test?a>b\" />",
        "<meta http-equiv = \"Content-Security-Policy\" content=\"connect-src *\">",
        "</HEAD><body>ok</body></html>",
    );
    let out_replaced = inject_execmedia_csp(preexisting, false);
    assert!(!out_replaced.contains("exec-studio:"));
    assert!(!out_replaced.contains("evil.test"));
    assert!(!out_replaced.contains("connect-src *"));
    assert!(out_replaced.contains("<meta charset=\"utf-8\">"));
    assert_eq!(
        out_replaced
            .to_ascii_lowercase()
            .matches("content-security-policy")
            .count(),
        1
    );
}

#[tokio::test]
async fn light_helper_modes_are_bounded_by_semaphore_and_honor_caller_cancellation() {
    assert_eq!(LIGHT_HELPER_CONCURRENCY, 4);
    let tmp = TempDir::create("light-sem");
    let app_data = tmp.0.join("app-data");
    let active_dir = tmp.0.join("active");
    fs::create_dir_all(&app_data).unwrap();
    fs::create_dir_all(&active_dir).unwrap();

    let script = tmp.0.join("fake-light.py");
    let body = format!(
        r#"#!/usr/bin/env python3
import json, os, sys, time
res_path = sys.argv[sys.argv.index("--result") + 1]
slot = os.path.join({active:?}, str(os.getpid()))
open(slot, "w").write("1"); peak = len(os.listdir({active:?})); time.sleep(0.12)
try: os.remove(slot)
except OSError: pass
open(res_path, "w").write(json.dumps({{"ok": True, "peak": peak}})); sys.exit(0)
"#,
        active = active_dir.to_string_lossy()
    );
    fs::write(&script, body).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    }

    let mut cfg = HelperConfig::new(script, app_data);
    cfg.process_registry = ChildProcessRegistry::new();
    cfg.light_semaphore = Arc::new(Semaphore::new(LIGHT_HELPER_CONCURRENCY));

    let observed_max = Arc::new(AtomicUsize::new(0));
    let mut handles = Vec::new();
    for i in 0..8 {
        let c = cfg.clone();
        let max_ref = observed_max.clone();
        handles.push(tokio::spawn(async move {
            let out = run_helper(
                &c,
                &format!("probe-sem-{i}"),
                HelperMode::Probe,
                json!({"v": 1}),
                CancelToken::new(),
                |_| {},
            )
            .await
            .unwrap();
            let peak = out.result["peak"].as_u64().unwrap() as usize;
            max_ref.fetch_max(peak, Ordering::Relaxed);
        }));
    }
    for h in handles {
        h.await.unwrap();
    }
    assert!(
        observed_max.load(Ordering::Relaxed) <= LIGHT_HELPER_CONCURRENCY,
        "peak concurrent light helpers exceeded 4"
    );

    // Exhaust permits and verify a queued light call cancels immediately on CancelToken.
    let mut held = Vec::new();
    for _ in 0..LIGHT_HELPER_CONCURRENCY {
        held.push(cfg.light_semaphore.clone().acquire_owned().await.unwrap());
    }
    let cancel = CancelToken::new();
    let cancel_trigger = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(20)).await;
        cancel_trigger.cancel();
    });
    let err = run_helper(
        &cfg,
        "probe-queued-cancel",
        HelperMode::Frame,
        json!({"v": 1}),
        cancel,
        |_| {},
    )
    .await
    .unwrap_err();
    assert!(matches!(err, HelperError::Cancelled { .. }));
    drop(held);
}

#[tokio::test]
async fn ephemeral_check_and_look_never_evict_exports_and_cancel_by_run_or_project() {
    let tmp = TempDir::create("ephem-reg");
    let app_data = tmp.0.join("app-data");
    fs::create_dir_all(&app_data).unwrap();
    let config = HelperConfig::new(
        write_fake_exec_media(&tmp.0, &tmp.0.join("inv.ndjson")),
        app_data,
    );
    let registry = JobRegistry::new(Arc::new(NoopKeepAwake));

    for i in 0..MAX_HISTORY {
        let job_id = format!("exp_keep_{i}");
        let g = registry
            .start_heavy_scoped(&job_id, Some(3), Some("cp_1"), None)
            .unwrap();
        for st in [
            JobState::Preparing,
            JobState::Encoding,
            JobState::Verifying,
            JobState::Saving,
        ] {
            g.transition(st).unwrap();
        }
        let out = ExportOutputInfo {
            handle: format!("{i:064x}"),
            project_id: "cp_1".into(),
            file_name: format!("out-{i}.mp4"),
            bytes: 100,
            duration_ms: 1000,
            plan_hash: "a".repeat(64),
            loudness: None,
        };
        g.finish_detailed(JobState::Done, None, Some(out), None)
            .unwrap();
    }

    let page = CapturePageSpec {
        html: "<!DOCTYPE html><html><body></body></html>".into(),
        width: 640,
        height: 360,
        fps: 30,
        assets: vec![],
        vendor_dir_override: None,
        needs_motion3d: false,
    };
    let scope = HeavyJobScope {
        local_epoch: Some(3),
        project_id: Some("cp_1"),
        run_id: Some("run_a"),
    };
    for i in 0..10 {
        run_motion_check_job(
            &config,
            &registry,
            None,
            &format!("mcheck-{i}"),
            scope,
            page.clone(),
            &[0.0],
            &[0.0],
            &["0.00s".into()],
        )
        .await
        .unwrap();
        run_capture_jobs(
            &config,
            &registry,
            None,
            &format!("tlook_{i}"),
            scope,
            page.clone(),
            vec![CaptureJobItem::Frames {
                times: vec![0.0],
                out_dir_rel: "frames".into(),
                max_width: Some(320),
            }],
        )
        .await
        .unwrap();
    }

    for i in 0..MAX_HISTORY {
        assert!(
            registry
                .status_scoped(&format!("exp_keep_{i}"), "cp_1", 3)
                .is_some(),
            "export exp_keep_{i} must never be evicted by check/look jobs"
        );
    }
    let slow_page = CapturePageSpec {
        html: "<!DOCTYPE html><html><body>SLOW_WAIT_FOR_CANCEL</body></html>".into(),
        ..page
    };
    let (reg_c, cfg_c, slow_c) = (registry.clone(), config.clone(), slow_page.clone());
    let task = tokio::spawn(async move {
        run_motion_check_job(
            &cfg_c,
            &reg_c,
            None,
            "mcheck-run-cancel",
            HeavyJobScope {
                local_epoch: Some(3),
                project_id: Some("cp_1"),
                run_id: Some("run_live"),
            },
            slow_c,
            &[0.0],
            &[0.0],
            &["0.0s".into()],
        )
        .await
    });
    for _ in 0..50 {
        if registry.has_active_for_project("cp_1") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(registry.has_active_for_project("cp_1") && !registry.has_active_for_project("cp_2"));
    assert!(registry.cancel_by_run("cp_1", "run_live", 3).is_some());
    assert!(task.await.unwrap().is_err());
    let (reg_p, cfg_p) = (registry.clone(), config);
    let task_p = tokio::spawn(async move {
        run_capture_jobs(
            &cfg_p,
            &reg_p,
            None,
            "tlook-proj-cancel",
            HeavyJobScope {
                local_epoch: Some(3),
                project_id: Some("cp_proj"),
                run_id: None,
            },
            slow_page,
            vec![CaptureJobItem::Frames {
                times: vec![0.0],
                out_dir_rel: "frames".into(),
                max_width: Some(320),
            }],
        )
        .await
    });
    for _ in 0..50 {
        if registry.has_active_for_project("cp_proj") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    registry.cancel_for_project("cp_proj");
    assert!(task_p.await.unwrap().is_err());
}
