//! Shared test fixtures and fake `exec-media` script builder for `helper_call_tests`.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::super::derive::queue::{DeriveFuture, DeriveJob, DeriveRunner};
use super::super::job::cancel::CancelToken;
use super::super::job::registry::KeepAwakeBackend;

#[derive(Default)]
pub(in crate::studio::video) struct NoopKeepAwake;
impl KeepAwakeBackend for NoopKeepAwake {
    fn set(&self, active: bool) -> bool {
        active
    }
}

pub(super) struct SpyDeriveRunner {
    pub(super) started: Arc<AtomicBool>,
}
impl DeriveRunner for SpyDeriveRunner {
    fn run(&self, _job: &DeriveJob, _cancel: CancelToken) -> DeriveFuture {
        let flag = self.started.clone();
        Box::pin(async move {
            flag.store(true, Ordering::SeqCst);
            Ok(())
        })
    }
}

pub(in crate::studio::video) struct TempDir(pub(in crate::studio::video) PathBuf);
impl TempDir {
    pub(in crate::studio::video) fn create(tag: &str) -> Self {
        let raw = std::env::temp_dir().join(format!("exec-hc-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&raw).unwrap();
        Self(raw.canonicalize().unwrap())
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) const TINY_PNG_B64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR4nGP4zwACTGQA/wH/l2u8sAAAAABJRU5ErkJggg==";

pub(in crate::studio::video) fn write_fake_exec_media(
    dir: &std::path::Path,
    log_path: &std::path::Path,
) -> PathBuf {
    let script = dir.join("fake-exec-media.py");
    let body = format!(
        r###"#!/usr/bin/env python3
import base64, json, os, signal, stat, sys, time
mode = sys.argv[1]
req_path = sys.argv[sys.argv.index("--request") + 1]
res_path = sys.argv[sys.argv.index("--result") + 1]
cancelled = False
signal.signal(signal.SIGTERM, lambda *_: globals().update(cancelled=True))
with open(req_path, "r", encoding="utf-8") as f: req = json.load(f)
job_dir, page_dir = req["jobDir"], req["page"]
with open(os.path.join(page_dir, "index.html"), "r", encoding="utf-8") as f: html = f.read()
assets, roots = req.get("assets", {{}}), req.get("roots", [])
for key in ["vendor/hf-runtime.iife.js", "vendor/gsap.min.js", "vendor/exec-kit.iife.js"]:
    assert key in assets
    t = os.path.realpath(assets[key])
    assert os.path.isfile(t) and any(t.startswith(os.path.realpath(r) + "/") or t == os.path.realpath(r) for r in roots)
with open({log:?}, "a", encoding="utf-8") as lf:
    lf.write(json.dumps({{"mode": mode, "job_mode": stat.S_IMODE(os.lstat(job_dir).st_mode), "page_mode": stat.S_IMODE(os.lstat(page_dir).st_mode), "has_execmedia_csp": "execmedia:" in html}}) + "\n")
if "SLOW_WAIT_FOR_CANCEL" in html:
    dl = time.time() + 10.0
    while time.time() < dl and not cancelled: time.sleep(0.02)
    with open(res_path, "w", encoding="utf-8") as out: json.dump({{"ok": False, "code": "cancelled", "message": "Cancelled"}}, out)
    sys.exit(4)
print(json.dumps({{"event": "progress", "phase": "capture", "pct": 55}}), flush=True)
if mode == "check":
    findings = [{{"level": "warn" if i else "error", "code": "text_overflow", "time": 0.33, "selector": "#h", "message": f"overflow {{i}}"}} for i in range(60)]
    with open(res_path, "w", encoding="utf-8") as out: json.dump({{"ok": True, "findings": findings}}, out)
    sys.exit(0)
if mode == "capture":
    png = base64.b64decode("{png_b64}")
    frames_out, overlays_out = [], []
    for job in req["jobs"]:
        if job["kind"] == "frames":
            os.makedirs(job["outDir"], exist_ok=True)
            for idx, _ in enumerate(job["times"]):
                fp = os.path.join(job["outDir"], f"frame_{{idx:02d}}.png")
                with open(fp, "wb") as pf: pf.write(png)
                frames_out.append(fp)
        elif job["kind"] == "overlay":
            os.makedirs(os.path.dirname(job["out"]), exist_ok=True)
            with open(job["out"], "wb") as ovf: ovf.write(b"FAKE_MOV_OVERLAY")
            overlays_out.append({{"file": job["out"], "startF": job["startF"], "endF": job["endF"], "codec": "hevcAlpha", "bytes": 16}})
    with open(res_path, "w", encoding="utf-8") as out: json.dump({{"ok": True, "frames": frames_out, "overlays": overlays_out}}, out)
    sys.exit(0)
sys.exit(2)
"###,
        log = log_path.to_string_lossy(),
        png_b64 = TINY_PNG_B64
    );
    fs::write(&script, body).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    }
    script
}
