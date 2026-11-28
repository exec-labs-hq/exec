//! Opt-in soak and footprint measurement for `scripts/agents/video-perf.mjs` (never part of the default run).
//! `EXEC_VIDEO_SOAK_N` exports (default 50) run through the real runner and the real staged `exec-media`, each
//! with a motion span so WebKit is exercised. Every export must succeed and leave nothing behind. A sampler
//! thread records `phys_footprint` and RSS of the helper, and the WebKit helper delta, as SEPARATE columns.
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use exec_domain::operation::process::ChildProcessRegistry;
use exec_domain::reliability::ServiceError;
use serde_json::json;

use super::export_e2e_tests::{build_e2e_capture_html, write_stereo_wav, TINY_PNG_B64};
use super::precheck::OsSystemProbe;
use super::registry::JobRegistry;
use super::run::{acquire_export_slot, run_export_job};
use super::run_test_fixture::FakeAwake;
use super::run_types::{
    CapturePageInput, ClipLabelInput, ExportJobRequest, ExportRunDeps, MotionSpanInput,
    RevealMetaInput, SourceRefInput,
};
use super::state::JobState;
use crate::studio::video::helper::{resolve_helper_binary, HelperConfig};
use crate::studio::video::video_tmp_root;

const MB: f64 = 1024.0 * 1024.0;

/// (pid, command) for every process, by argument array, no shell.
fn processes() -> Vec<(i32, String)> {
    let out = std::process::Command::new("/bin/ps")
        .args(["-axo", "pid=,comm="])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            let (pid, comm) = line.split_once(' ')?;
            Some((pid.parse().ok()?, comm.trim().to_owned()))
        })
        .collect()
}

/// (phys_footprint bytes, resident bytes) of one process, `None` once it is gone.
fn usage(pid: i32) -> Option<(u64, u64)> {
    let mut info: libc::rusage_info_v4 = unsafe { std::mem::zeroed() };
    let rc = unsafe {
        libc::proc_pid_rusage(
            pid,
            libc::RUSAGE_INFO_V4,
            &mut info as *mut _ as *mut libc::rusage_info_t,
        )
    };
    (rc == 0).then_some((info.ri_phys_footprint, info.ri_resident_size))
}

fn helper_pids() -> Vec<i32> {
    processes()
        .into_iter()
        .filter(|(_, c)| c.ends_with("/exec-media"))
        .map(|(p, _)| p)
        .collect()
}
fn webkit_footprint() -> u64 {
    processes()
        .into_iter()
        .filter(|(_, c)| c.contains("com.apple.WebKit."))
        .filter_map(|(p, _)| usage(p))
        .map(|u| u.0)
        .sum()
}

#[derive(Default)]
struct Peaks {
    helper_footprint: AtomicU64,
    helper_rss: AtomicU64,
    webkit_footprint: AtomicU64,
}

fn spawn_sampler(peaks: Arc<Peaks>, stop: Arc<AtomicBool>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        while !stop.load(Ordering::Acquire) {
            for pid in helper_pids() {
                if let Some((fp, rss)) = usage(pid) {
                    peaks.helper_footprint.fetch_max(fp, Ordering::AcqRel);
                    peaks.helper_rss.fetch_max(rss, Ordering::AcqRel);
                }
            }
            peaks
                .webkit_footprint
                .fetch_max(webkit_footprint(), Ordering::AcqRel);
            std::thread::sleep(Duration::from_millis(60));
        }
    })
}

fn request(i: usize, downloads: &Path, img: &str, aud: &str) -> ExportJobRequest {
    ExportJobRequest {
        job_id: format!("soak-{i}"),
        project_id: "cp_33333333-3333-3333-3333-333333333333".into(),
        project_title: "Soak".into(),
        custom_name: None,
        requested_folder: None,
        default_downloads_dir: Some(downloads.to_path_buf()),
        timestamp_override: Some("20261121-0000".into()),
        plan_hash: "d".repeat(64),
        est_bytes: 1024 * 1024,
        spec: json!({
            "v": 1, "roots": [], "jobDir": "", "outDir": "", "name": "",
            "settings": {"width": 320, "height": 240, "fps": 30, "videoKbps": 1200, "audioKbps": 192, "keyframeSec": 2},
            "durationF": 60,
            "visual": [{"id": "c_img", "track": 0, "kind": "image", "path": format!("{img}.png"), "startF": 0, "durF": 60, "inMs": 0, "speed": 1.0, "fit": "cover"}],
            "overlays": [{"file": "", "startF": 0, "endF": 15}],
            "audio": [{"id": "c_aud", "path": format!("{aud}.wav"), "startF": 0, "durF": 60, "inMs": 0, "speed": 1.0, "points": [{"tMs": 0, "v": 0.0}, {"tMs": 2000, "v": 0.9}]}],
        }),
        motion_spans: vec![MotionSpanInput {
            index: 0,
            start_f: 0,
            end_f: 15,
            opaque: false,
            clip_ids: Vec::new(),
        }],
        capture_page: Some(CapturePageInput {
            html: build_e2e_capture_html(320, 240, 2.0),
            width: 320,
            height: 240,
            fps: 30,
            assets: Vec::new(),
            asset_keys: BTreeMap::new(),
            vendor_dir_override: None,
            needs_motion3d: false,
        }),
        clips: vec![
            ClipLabelInput {
                id: "c_img".into(),
                name: "Still".into(),
                hash: Some(img.into()),
                ext: Some("png".into()),
            },
            ClipLabelInput {
                id: "c_aud".into(),
                name: "Bed".into(),
                hash: Some(aud.into()),
                ext: Some("wav".into()),
            },
        ],
        media: vec![
            SourceRefInput {
                hash: img.into(),
                ext: "png".into(),
            },
            SourceRefInput {
                hash: aud.into(),
                ext: "wav".into(),
            },
        ],
        reveal_meta: Some(RevealMetaInput {
            thread_id: "th_soak".into(),
            local_epoch: 1,
            account_epoch: 1,
        }),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "opt-in soak: run through scripts/agents/video-perf.mjs"]
async fn fifty_real_exports_all_succeed_and_leave_nothing_behind() {
    let n: usize = std::env::var("EXEC_VIDEO_SOAK_N")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(50);
    let exe = resolve_helper_binary().expect("staged exec-media must exist");
    let root = std::env::temp_dir()
        .join(format!("exec-soak-{}", uuid::Uuid::new_v4()))
        .canonicalize_or_create();
    let (app_data, media) = (root.join("app-data"), root.join("media"));
    fs::create_dir_all(&app_data).unwrap();
    fs::create_dir_all(&media).unwrap();
    let (img, aud) = ("a".repeat(40), "b".repeat(40));
    fs::write(
        media.join(format!("{img}.png")),
        base64::engine::general_purpose::STANDARD
            .decode(TINY_PNG_B64)
            .unwrap(),
    )
    .unwrap();
    write_stereo_wav(&media.join(format!("{aud}.wav")), 48_000, 2_000);

    let registry = JobRegistry::new(Arc::new(FakeAwake::default()));
    let webkit_baseline = webkit_footprint();
    let helpers_before = helper_pids().len();
    let (mut ok, mut failures, mut leftovers, mut samples) =
        (0usize, Vec::new(), Vec::new(), Vec::new());
    for i in 0..n {
        let downloads = root.join(format!("dl-{i}"));
        fs::create_dir_all(&downloads).unwrap();
        let peaks = Arc::new(Peaks::default());
        let stop = Arc::new(AtomicBool::new(false));
        let sampler = spawn_sampler(peaks.clone(), stop.clone());
        let mut cfg = HelperConfig::new(exe.clone(), app_data.clone());
        cfg.process_registry = ChildProcessRegistry::new();
        let media_dir = media.clone();
        let deps = ExportRunDeps {
            config: cfg,
            derive: None,
            probe: Arc::new(OsSystemProbe),
            resolve_source: Arc::new(move |h, e| {
                let p = media_dir.join(format!("{h}.{e}"));
                p.is_file()
                    .then_some(p)
                    .ok_or_else(|| ServiceError::new("not_found", "missing", false))
            }),
            on_complete: Arc::new(|_| Box::pin(async { Ok("f".repeat(64)) })),
            on_event: Arc::new(|_| {}),
        };
        let guard = acquire_export_slot(&registry, &format!("soak-{i}")).unwrap();
        let snap = run_export_job(guard, request(i, &downloads, &img, &aud), deps).await;
        stop.store(true, Ordering::Release);
        sampler.join().unwrap();
        if snap.state == JobState::Done {
            ok += 1;
        } else {
            failures.push(json!({"i": i, "state": format!("{:?}", snap.state)}));
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
        let names: Vec<String> = fs::read_dir(&downloads)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        let mp4s = names.iter().filter(|n| n.ends_with(".mp4")).count();
        let part = names.iter().any(|n| n.contains(".part"));
        let orphans = helper_pids().len().saturating_sub(helpers_before);
        let job_dir = video_tmp_root(&app_data).join(format!("soak-{i}")).exists();
        if part
            || orphans > 0
            || job_dir
            || registry.has_active_heavy()
            || (snap.state == JobState::Done && mp4s != 1)
        {
            leftovers.push(json!({"i": i, "part": part, "orphanHelpers": orphans, "jobDir": job_dir, "mp4": mp4s}));
        }
        samples.push(json!({
            "helperPhysFootprintMb": peaks.helper_footprint.load(Ordering::Acquire) as f64 / MB,
            "helperRssMb": peaks.helper_rss.load(Ordering::Acquire) as f64 / MB,
            "webkitFootprintDeltaMb": (peaks.webkit_footprint.load(Ordering::Acquire) as f64 - webkit_baseline as f64) / MB,
        }));
    }
    let tmp_left = fs::read_dir(video_tmp_root(&app_data))
        .map(|d| d.count())
        .unwrap_or(0);
    let report = json!({"n": n, "ok": ok, "failures": failures, "leftovers": leftovers, "videoTmpEntriesLeft": tmp_left,
        "samples": samples, "note": "phys_footprint and RSS are separate columns, never summed; WebKit delta is system-wide against the pre-run baseline"});
    if let Ok(out) = std::env::var("EXEC_VIDEO_SOAK_OUT") {
        fs::write(out, serde_json::to_vec_pretty(&report).unwrap()).unwrap();
    }
    let _ = fs::remove_dir_all(&root);
    assert!(ok * 100 >= n * 99, "success {ok}/{n}: {failures:?}");
    assert!(
        leftovers.is_empty() && tmp_left == 0,
        "leftovers: {leftovers:?} tmp {tmp_left}"
    );
}

trait Canonical {
    fn canonicalize_or_create(self) -> std::path::PathBuf;
}
impl Canonical for std::path::PathBuf {
    fn canonicalize_or_create(self) -> std::path::PathBuf {
        fs::create_dir_all(&self).unwrap();
        self.canonicalize().unwrap()
    }
}
