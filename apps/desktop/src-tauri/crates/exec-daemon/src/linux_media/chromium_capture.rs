//! `execd media check` and `execd media capture` motion composition runners over pipe CDP.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{json, Value};

pub use super::cdp_pipe::{chromium_temp_dir, should_disable_chromium_sandbox, PipeCdpClient};
use super::MediaError;

const CHECK_DEADLINE: Duration = Duration::from_secs(45);
const CAPTURE_DEADLINE: Duration = Duration::from_secs(300);

fn open_local_html_session(
    html_path: &Path,
    width: u32,
    height: u32,
    deadline: Instant,
) -> Result<(PipeCdpClient, String, Vec<Value>), MediaError> {
    if !(16..=4096).contains(&width) || !(16..=4096).contains(&height) {
        return Err(MediaError::invalid(
            "Viewport dimensions must be between 16 and 4096.",
        ));
    }
    let canon = html_path
        .canonicalize()
        .map_err(|_| MediaError::invalid("HTML composition file does not exist."))?;
    if !canon.is_file() {
        return Err(MediaError::invalid(
            "HTML composition path must be a regular file.",
        ));
    }
    let mut cdp = PipeCdpClient::launch(width, height, &[])?;
    let mut findings = Vec::new();
    let collect = |ev: &Value, out: &mut Vec<Value>| {
        if ev.get("method").and_then(Value::as_str) == Some("Runtime.exceptionThrown") {
            let text = ev
                .pointer("/params/exceptionDetails/text")
                .and_then(Value::as_str)
                .unwrap_or("Uncaught script error");
            out.push(json!({
                "level": "error",
                "code": "script_error",
                "time": 0.0,
                "message": text,
            }));
        }
    };
    let created = cdp.call(
        "Target.createTarget",
        json!({ "url": "about:blank" }),
        None,
        deadline,
        |_| {},
    )?;
    let tid = created
        .get("targetId")
        .and_then(Value::as_str)
        .ok_or_else(|| MediaError::failed("browser_failed", "Missing targetId."))?
        .to_owned();
    let attached = cdp.call(
        "Target.attachToTarget",
        json!({ "targetId": tid, "flatten": true }),
        None,
        deadline,
        |_| {},
    )?;
    let sid = attached
        .get("sessionId")
        .and_then(Value::as_str)
        .ok_or_else(|| MediaError::failed("browser_failed", "Missing sessionId."))?
        .to_owned();
    cdp.call("Page.enable", json!({}), Some(&sid), deadline, |e| {
        collect(e, &mut findings)
    })?;
    cdp.call("Runtime.enable", json!({}), Some(&sid), deadline, |e| {
        collect(e, &mut findings)
    })?;
    cdp.call(
        "Emulation.setDeviceMetricsOverride",
        json!({
            "width": width,
            "height": height,
            "deviceScaleFactor": 1,
            "mobile": false,
        }),
        Some(&sid),
        deadline,
        |e| collect(e, &mut findings),
    )?;
    cdp.call(
        "Page.navigate",
        json!({ "url": format!("file://{}", canon.to_string_lossy()) }),
        Some(&sid),
        deadline,
        |e| collect(e, &mut findings),
    )?;
    let ready_expr = r#"(async () => {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
            if (typeof window.__hfStartupError === 'string' && window.__hfStartupError.length > 0) {
                return { ok: false, error: window.__hfStartupError };
            }
            const p = window.__player;
            if (p && (window.__renderReady === true || p.ready === true || (window.__playerReady === true && typeof p.seek === 'function'))) break;
            if (window.__execMotion && typeof window.__execMotion === 'object') break;
            if (document.readyState === 'complete' && !document.querySelector('script[src*="hf-runtime"]')) break;
            await new Promise(r => setTimeout(r, 15));
        }
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        await Promise.all(Array.from(document.images || []).map(i => i.decode ? i.decode().catch(() => {}) : undefined));
        return { ok: true, loadErrors: window.__execLoadErrors || [], startupError: window.__hfStartupError || null };
    })()"#;
    let ready = cdp.call(
        "Runtime.evaluate",
        json!({ "expression": ready_expr, "awaitPromise": true, "returnByValue": true }),
        Some(&sid),
        deadline,
        |e| collect(e, &mut findings),
    )?;
    if let Some(se) = ready
        .pointer("/result/value/startupError")
        .and_then(Value::as_str)
    {
        findings
            .push(json!({ "level": "error", "code": "startup_error", "time": 0.0, "message": se }));
    }
    if let Some(le) = ready
        .pointer("/result/value/loadErrors")
        .and_then(Value::as_array)
    {
        for err in le.iter().take(32) {
            findings.push(json!({
                "level": "error",
                "code": "asset_load_error",
                "time": 0.0,
                "message": err.get("message").and_then(Value::as_str).unwrap_or("Asset failed to load"),
            }));
        }
    }
    Ok((cdp, sid, findings))
}

pub fn run_check(html_path: &Path, width: u32, height: u32, fps: u32) -> Result<Value, MediaError> {
    let deadline = Instant::now() + CHECK_DEADLINE;
    let (mut cdp, sid, mut findings) = open_local_html_session(html_path, width, height, deadline)?;
    let expr = r#"(function(){
        const m = window.__execMotion;
        if (m && typeof m === 'object') {
            const extra = typeof m.check === 'function' ? (m.check() || []) : [];
            return { hasMotion: true, findings: Array.isArray(extra) ? extra.slice(0, 50) : [] };
        }
        const p = window.__player;
        const tl = window.__timelines && typeof window.__timelines === 'object' && Object.keys(window.__timelines).length > 0;
        if (p && (typeof p.seek === 'function' || typeof p.renderSeek === 'function') && tl) {
            return { hasMotion: true, findings: [] };
        }
        return { hasMotion: false, findings: [] };
    })()"#;
    let probe = cdp.call(
        "Runtime.evaluate",
        json!({ "expression": expr, "awaitPromise": true, "returnByValue": true }),
        Some(&sid),
        deadline,
        |_| {},
    )?;
    let value = probe
        .pointer("/result/value")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let has_motion = value
        .get("hasMotion")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if !has_motion {
        findings.push(json!({
            "level": "error",
            "code": "missing_exec_motion",
            "time": 0.0,
            "message": "window.__execMotion was not registered by the composition.",
        }));
    }
    if let Some(extra) = value.get("findings").and_then(Value::as_array) {
        findings.extend(extra.iter().take(50).cloned());
    }
    Ok(json!({
        "ok": true,
        "valid": has_motion && findings.is_empty(),
        "hasExecMotion": has_motion,
        "fps": fps,
        "findings": findings,
    }))
}

pub fn run_capture_times(
    html_path: &Path,
    output_dir: &Path,
    times_sec: &[f64],
    width: u32,
    height: u32,
    background: Option<&str>,
) -> Result<Vec<PathBuf>, MediaError> {
    if times_sec.is_empty() || times_sec.len() > 3600 {
        return Err(MediaError::invalid("Invalid capture frame count."));
    }
    fs::create_dir_all(output_dir).map_err(|_| {
        MediaError::failed("io_error", "Could not create capture output directory.")
    })?;
    let deadline = Instant::now() + CAPTURE_DEADLINE;
    let (mut cdp, sid, _) = open_local_html_session(html_path, width, height, deadline)?;
    let bg_js = background
        .map(|bg| serde_json::to_string(bg).unwrap_or_else(|_| "\"#000000\"".into()))
        .unwrap_or_else(|| "null".into());
    let mut written = Vec::with_capacity(times_sec.len());
    for (idx, &time_s) in times_sec.iter().enumerate() {
        let seek = format!(
            r#"(async () => {{
                const bg = {bg_js}, t = {time_s:.6};
                if (typeof bg === 'string') {{
                    document.documentElement.style.setProperty('background', bg, 'important');
                    if (document.body) document.body.style.setProperty('background', bg, 'important');
                }}
                const p = window.__player, __q = [], __raf = window.requestAnimationFrame;
                window.requestAnimationFrame = (cb) => (__q.push(cb), __q.length);
                try {{
                    if (p && typeof p.renderSeek === 'function') p.renderSeek(t);
                    else if (p && typeof p.seek === 'function') await Promise.resolve(p.seek(t));
                    else if (window.__execMotion && typeof window.__execMotion.seek === 'function') await window.__execMotion.seek(t);
                }} finally {{ window.requestAnimationFrame = __raf; }}
                for (let i = 0; i < __q.length && i < 64; i++) {{ try {{ __q[i](t * 1000); }} catch {{}} }}
                void (document.body && document.body.offsetHeight);
                return true;
            }})()"#
        );
        cdp.call(
            "Runtime.evaluate",
            json!({ "expression": seek, "awaitPromise": true, "returnByValue": true }),
            Some(&sid),
            deadline,
            |_| {},
        )?;
        let shot = cdp.call(
            "Page.captureScreenshot",
            json!({ "format": "png" }),
            Some(&sid),
            deadline,
            |_| {},
        )?;
        let b64 = shot
            .get("data")
            .and_then(Value::as_str)
            .ok_or_else(|| MediaError::failed("browser_failed", "Screenshot returned no data."))?;
        let png_bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|_| MediaError::failed("browser_failed", "Invalid screenshot base64."))?;
        let frame_path = output_dir.join(format!("frame-{idx:05}.png"));
        fs::write(&frame_path, png_bytes)
            .map_err(|_| MediaError::failed("io_error", "Could not write captured PNG frame."))?;
        written.push(frame_path);
    }
    Ok(written)
}

pub fn run_capture(
    html_path: &Path,
    output_dir: &Path,
    fps: u32,
    frames: u32,
    width: u32,
    height: u32,
) -> Result<Value, MediaError> {
    if !(1..=120).contains(&fps) || !(1..=3600).contains(&frames) {
        return Err(MediaError::invalid("Invalid capture fps or frame count."));
    }
    let times: Vec<f64> = (0..frames).map(|i| (i as f64) / (fps as f64)).collect();
    let paths = run_capture_times(
        html_path,
        output_dir,
        &times,
        width,
        height,
        Some("#000000"),
    )?;
    let written: Vec<String> = paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    Ok(json!({
        "ok": true,
        "frames": written,
        "count": frames,
        "fps": fps,
        "width": width,
        "height": height,
    }))
}
